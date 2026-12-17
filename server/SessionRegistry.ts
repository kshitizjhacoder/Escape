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
        session.controllerId = null;
        session.token = null;
        session.usedCode = null;
        this.issueCode(session);
        return session.id;
      }
    }
    return null;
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
