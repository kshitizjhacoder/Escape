import { timingSafeEqual } from "node:crypto";
import { PAIRING } from "../src/net/protocol";

/**
 * Pairing sessions: one per open game page. Holds the 6-digit codes, their expiry, the
 * lockout after wrong codes, and which phone is paired. No networking here, so every rule
 * can be tested with a fake clock.
 *
 * Rules (design doc, Section 3.4):
 * - A code is valid for 60 s; then a new code is issued.
 * - A code works once. After pairing it is used up; a new code is issued when the phone leaves.
 * - One phone per game. A second phone is refused while one is connected.
 * - After 5 wrong codes, all pairing is locked for 60 s. All codes are replaced when the
 *   lock starts and again when it ends, so anything learnt by guessing is useless.
 * - When a paired phone's connection drops, its place is kept for a grace period. The phone
 *   may come back with its secret resume token (given at pairing, replaced at every resume).
 *   While it is away the game stays "busy" for other phones. After the grace period, or when
 *   the game page closes, the token no longer works.
 */

export interface RegistryDeps {
  /** Current time in milliseconds. */
  readonly now: () => number;
  /** A random 6-digit code. */
  readonly randomCode: () => string;
  /** A random, unguessable session token. */
  readonly randomToken: () => string;
}

export interface SessionView {
  readonly id: number;
  /** Current code, or null while a phone is paired. */
  readonly code: string | null;
  readonly expiresAt: number;
  readonly paired: boolean;
}

export type PairResult =
  | { readonly ok: true; readonly sessionId: number; readonly token: string }
  | { readonly ok: false; readonly reason: "locked"; readonly until: number }
  | { readonly ok: false; readonly reason: "bad-code"; readonly attemptsLeft: number }
  | { readonly ok: false; readonly reason: "expired" }
  | { readonly ok: false; readonly reason: "busy" };

export type ResumeResult =
  | {
      readonly ok: true;
      readonly sessionId: number;
      /** The new resume token (the old one no longer works). */
      readonly token: string;
      /**
       * The phone connection this one replaces, when the server had not yet noticed the old one
       * drop (a half-open connection after a Wi-Fi blip). The caller closes it. Null if the
       * phone was already marked away.
       */
      readonly replaced: number | null;
    }
  | { readonly ok: false };

export interface TickResult {
  /** Sessions whose code changed (they need to show the new code). */
  readonly rotated: readonly number[];
  /** True when a lockout ended on this tick. */
  readonly unlocked: boolean;
}

interface Session {
  id: number;
  code: string | null;
  /** The code that was used to pair, kept to tell a second phone "busy" instead of "wrong code". */
  usedCode: string | null;
  expiresAt: number;
  controllerId: number | null;
  token: string | null;
  /** True while the paired phone's connection is down and its place is being kept. */
  away: boolean;
  /** When an away phone's place is given up, in milliseconds. */
  resumeUntil: number;
}

export class SessionRegistry {
  private readonly sessions = new Map<number, Session>();
  private nextId = 1;
  private wrongAttempts = 0;
  private lockedUntilMs = 0;

  constructor(private readonly deps: RegistryDeps) {}

  /** Time the current lockout ends, or 0 when pairing is not locked. */
  get lockedUntil(): number {
    return this.lockedUntilMs;
  }

  /** Start a session for a newly opened game page, with a fresh code. */
  createSession(): SessionView {
    const session: Session = {
      id: this.nextId,
      code: null,
      usedCode: null,
      expiresAt: 0,
      controllerId: null,
      token: null,
      away: false,
      resumeUntil: 0,
    };
    this.nextId += 1;
    this.sessions.set(session.id, session);
    this.issueCode(session);
    return this.view(session);
  }

  /** Forget a session (its game page closed). Returns the paired phone's id, if any. */
  removeSession(id: number): number | null {
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    return session?.controllerId ?? null;
  }

  getSession(id: number): SessionView | null {
    const session = this.sessions.get(id);
    return session ? this.view(session) : null;
  }

  /** The phone paired with a session, if any. */
  controllerOf(sessionId: number): number | null {
    return this.sessions.get(sessionId)?.controllerId ?? null;
  }

  /** The session a phone is paired with, if any. */
  sessionOfController(controllerId: number): number | null {
    for (const session of this.sessions.values()) {
      if (session.controllerId === controllerId) return session.id;
    }
    return null;
  }

  /**
   * Try to pair a phone with a code. A wrong code counts towards the lockout; an expired
   * code, a busy game or a locked state does not.
   */
  pair(code: string, controllerId: number): PairResult {
    const now = this.deps.now();
    if (this.lockedUntilMs > now) {
      return { ok: false, reason: "locked", until: this.lockedUntilMs };
    }

    const match = [...this.sessions.values()].find((s) => s.code === code);
    if (!match) {
      const used = [...this.sessions.values()].some((s) => s.usedCode === code && s.controllerId !== null);
      if (used) {
        return { ok: false, reason: "busy" };
      }
      return this.wrongCode(now);
    }
    if (match.expiresAt <= now) {
      return { ok: false, reason: "expired" };
    }

    match.usedCode = code;
    match.code = null;
    match.controllerId = controllerId;
    match.token = this.deps.randomToken();
    this.wrongAttempts = 0;
    return { ok: true, sessionId: match.id, token: match.token };
  }

  /** A phone disconnected. Frees its session and issues a new code. Returns the session id. */
  releaseController(controllerId: number): number | null {
    for (const session of this.sessions.values()) {
      if (session.controllerId === controllerId) {
        this.free(session);
        return session.id;
      }
    }
    return null;
  }

  /**
   * A paired phone's connection dropped: keep its place for `graceMs` so it can resume.
   * Returns the session id, or null if the phone was not paired (or was replaced already).
   */
  suspendController(controllerId: number, graceMs: number): number | null {
    for (const session of this.sessions.values()) {
      if (session.controllerId === controllerId && !session.away) {
        session.away = true;
        session.resumeUntil = this.deps.now() + graceMs;
        return session.id;
      }
    }
    return null;
  }

  /** True while the session's phone is away (dropped, inside its grace period). */
  isAway(sessionId: number): boolean {
    return this.sessions.get(sessionId)?.away ?? false;
  }

  /**
   * A phone came back with its resume token. The token is compared in constant time and works
   * once: on success the phone gets a new one. It is accepted while the phone is away (inside
   * the grace period), or while the server still thinks the old connection is open (the old
   * one is then replaced). Not affected by the wrong-code lockout: tokens cannot be guessed,
   * and someone typing wrong codes must not be able to keep the real phone out.
   */
  resume(token: string, controllerId: number): ResumeResult {
    const now = this.deps.now();
    for (const session of this.sessions.values()) {
      if (session.controllerId === null || session.token === null) continue;
      if (!tokensMatch(session.token, token)) continue;
      if (session.away && session.resumeUntil <= now) return { ok: false };
      const replaced = session.away ? null : session.controllerId;
      session.controllerId = controllerId;
      session.away = false;
      session.resumeUntil = 0;
      session.token = this.deps.randomToken();
      return { ok: true, sessionId: session.id, token: session.token, replaced };
    }
    return { ok: false };
  }

  /**
   * Give up on phones that stayed away past their grace period: free their sessions and issue
   * new codes. Returns the sessions that were freed (their game pages need the new code).
   */
  expireAway(): number[] {
    const now = this.deps.now();
    const expired: number[] = [];
    for (const session of this.sessions.values()) {
      if (session.away && session.resumeUntil <= now) {
        this.free(session);
        expired.push(session.id);
      }
    }
    return expired;
  }

  private free(session: Session): void {
    session.controllerId = null;
    session.token = null;
    session.usedCode = null;
    session.away = false;
    session.resumeUntil = 0;
    this.issueCode(session);
  }

  /** Call about once a second: replaces expired codes and ends a lockout when its time is up. */
  tick(): TickResult {
    const now = this.deps.now();
    const rotated: number[] = [];
    let unlocked = false;

    if (this.lockedUntilMs > 0 && this.lockedUntilMs <= now) {
      this.lockedUntilMs = 0;
      unlocked = true;
      for (const session of this.sessions.values()) {
        if (session.controllerId === null) {
          this.issueCode(session);
          rotated.push(session.id);
        }
      }
      return { rotated, unlocked };
    }

    if (this.lockedUntilMs === 0) {
      for (const session of this.sessions.values()) {
        if (session.controllerId === null && session.expiresAt <= now) {
          this.issueCode(session);
          rotated.push(session.id);
        }
      }
    }
    return { rotated, unlocked };
  }

  private wrongCode(now: number): PairResult {
    this.wrongAttempts += 1;
    if (this.wrongAttempts >= PAIRING.maxWrongAttempts) {
      this.wrongAttempts = 0;
      this.lockedUntilMs = now + PAIRING.lockoutMs;
      // Replace every code at once, so codes seen before the lock are useless.
      for (const session of this.sessions.values()) {
        if (session.controllerId === null) this.issueCode(session);
      }
      return { ok: false, reason: "locked", until: this.lockedUntilMs };
    }
    return { ok: false, reason: "bad-code", attemptsLeft: PAIRING.maxWrongAttempts - this.wrongAttempts };
  }

  private issueCode(session: Session): void {
    const inUse = new Set([...this.sessions.values()].map((s) => s.code).filter((c) => c !== null));
    let code = this.deps.randomCode();
    for (let tries = 0; inUse.has(code) && tries < 20; tries += 1) {
      code = this.deps.randomCode();
    }
    session.code = code;
    session.expiresAt = this.deps.now() + PAIRING.codeLifetimeMs;
  }

  private view(session: Session): SessionView {
    return {
      id: session.id,
      code: session.code,
      expiresAt: session.expiresAt,
      paired: session.controllerId !== null,
    };
  }
}

/** Compare two tokens without leaking, through timing, how much of a guess was right. */
function tokensMatch(expected: string, given: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(given, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
