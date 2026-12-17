import { describe, expect, it } from "vitest";
import { SessionRegistry } from "../../server/SessionRegistry";
import { PAIRING } from "../../src/net/protocol";

/** Registry with a fake clock and predictable codes: 100001, 100002, … */
function setup() {
  let now = 1_000_000;
  let nextCode = 100_000;
  let nextToken = 0;
  const registry = new SessionRegistry({
    now: () => now,
    randomCode: () => String((nextCode += 1)),
    randomToken: () => `token-${(nextToken += 1)}`,
  });
  return {
    registry,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

describe("pairing codes", () => {
  it("gives each game page its own 6-digit code, valid for 60 s", () => {
    const { registry, now } = setup();
    const a = registry.createSession();
    const b = registry.createSession();
    expect(a.code).toMatch(/^\d{6}$/);
    expect(b.code).not.toBe(a.code);
    expect(a.expiresAt).toBe(now() + PAIRING.codeLifetimeMs);
  });

  it("pairs a phone with the right code and returns a session token", () => {
    const { registry } = setup();
    const s = registry.createSession();
    const result = registry.pair(s.code!, 7);
    expect(result).toEqual({ ok: true, sessionId: s.id, token: "token-1" });
    expect(registry.getSession(s.id)?.paired).toBe(true);
    expect(registry.sessionOfController(7)).toBe(s.id);
  });

  it("uses a code once: it cannot pair a second phone", () => {
    const { registry } = setup();
    const s = registry.createSession();
    const code = s.code!;
    registry.pair(code, 1);
    expect(registry.getSession(s.id)?.code).toBeNull();
    expect(registry.pair(code, 2)).toEqual({ ok: false, reason: "busy" });
  });

  it("refuses an expired code without counting it as a wrong guess", () => {
    const { registry, advance } = setup();
    const s = registry.createSession();
    advance(PAIRING.codeLifetimeMs);
    expect(registry.pair(s.code!, 1)).toEqual({ ok: false, reason: "expired" });
    // Five more wrong codes are needed to lock, so the expired one was not counted.
    for (let i = 0; i < PAIRING.maxWrongAttempts - 1; i += 1) {
      expect(registry.pair("000000", 1).ok).toBe(false);
    }
    expect(registry.lockedUntil).toBe(0);
  });

  it("issues a new code when the old one expires", () => {
    const { registry, advance } = setup();
    const s = registry.createSession();
    advance(PAIRING.codeLifetimeMs - 1);
    expect(registry.tick().rotated).toEqual([]);
    advance(1);
    expect(registry.tick().rotated).toEqual([s.id]);
    const fresh = registry.getSession(s.id)!;
    expect(fresh.code).not.toBe(s.code);
    expect(registry.pair(fresh.code!, 1).ok).toBe(true);
  });

  it("does not replace the code while a phone is paired", () => {
    const { registry, advance } = setup();
    const s = registry.createSession();
    registry.pair(s.code!, 1);
    advance(PAIRING.codeLifetimeMs * 3);
    expect(registry.tick().rotated).toEqual([]);
  });

  it("issues a fresh code when the phone disconnects", () => {
    const { registry } = setup();
    const s = registry.createSession();
    registry.pair(s.code!, 1);
    expect(registry.releaseController(1)).toBe(s.id);
    const after = registry.getSession(s.id)!;
    expect(after.paired).toBe(false);
    expect(after.code).toMatch(/^\d{6}$/);
    expect(after.code).not.toBe(s.code);
  });

  it("forgets a session when its game page closes, and reports the paired phone", () => {
    const { registry } = setup();
    const s = registry.createSession();
    registry.pair(s.code!, 9);
    expect(registry.removeSession(s.id)).toBe(9);
    expect(registry.getSession(s.id)).toBeNull();
    expect(registry.sessionOfController(9)).toBeNull();
  });
});

describe("lockout after wrong codes", () => {
  it("counts down the tries left", () => {
    const { registry } = setup();
    registry.createSession();
    expect(registry.pair("000000", 1)).toEqual({ ok: false, reason: "bad-code", attemptsLeft: 4 });
    expect(registry.pair("000000", 1)).toEqual({ ok: false, reason: "bad-code", attemptsLeft: 3 });
  });

  it("locks all pairing for 60 s after 5 wrong codes, even for the right code", () => {
    const { registry, now } = setup();
    const s = registry.createSession();
    for (let i = 0; i < PAIRING.maxWrongAttempts - 1; i += 1) registry.pair("000000", 1);
    const lock = registry.pair("000000", 1);
    expect(lock).toEqual({ ok: false, reason: "locked", until: now() + PAIRING.lockoutMs });
    const current = registry.getSession(s.id)!.code!;
    expect(registry.pair(current, 2)).toMatchObject({ ok: false, reason: "locked" });
  });

  it("replaces every code when the lock starts, so a code seen before is useless", () => {
    const { registry, advance } = setup();
    const s = registry.createSession();
    const before = s.code!;
    for (let i = 0; i < PAIRING.maxWrongAttempts; i += 1) registry.pair("000000", 1);
    advance(PAIRING.lockoutMs);
    const { unlocked, rotated } = registry.tick();
    expect(unlocked).toBe(true);
    expect(rotated).toEqual([s.id]);
    expect(registry.pair(before, 2)).toMatchObject({ ok: false, reason: "bad-code" });
    expect(registry.pair(registry.getSession(s.id)!.code!, 2).ok).toBe(true);
  });

  it("resets the wrong-code count after a successful pairing", () => {
    const { registry } = setup();
    const s = registry.createSession();
    for (let i = 0; i < PAIRING.maxWrongAttempts - 1; i += 1) registry.pair("000000", 1);
    registry.pair(s.code!, 1);
    expect(registry.pair("000000", 2)).toEqual({ ok: false, reason: "bad-code", attemptsLeft: 4 });
  });
});
