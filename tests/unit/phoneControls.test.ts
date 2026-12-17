import { describe, expect, it } from "vitest";
import { FULL_LOCK_DRAG, InputSender, type InputMessage, STEER_DEADZONE, steerFromDrag } from "../../controller/controls";
import { RateLimiter } from "../../server/RateLimiter";
import { mergeInputs, PhoneInput } from "../../src/net/PhoneInput";
import { nextState, parseServerToHost } from "../../src/net/PhoneLink";
import { INPUT, NEUTRAL_DRIVE, parseControllerMessage } from "../../src/net/protocol";
import { NEUTRAL_INPUT } from "../../src/vehicle/VehiclePhysics";

const input = (fields: Record<string, unknown>): string =>
  JSON.stringify({ type: "input", seq: 1, steering: 0, throttle: 0, brake: 0, handbrake: false, ...fields });

describe("phone input messages (server side)", () => {
  it("accepts a complete input message", () => {
    expect(parseControllerMessage(input({ seq: 7, steering: -0.5, throttle: 1 }))).toEqual({
      type: "input",
      seq: 7,
      steering: -0.5,
      throttle: 1,
      brake: 0,
      handbrake: false,
    });
  });

  it("clamps values to their allowed ranges", () => {
    expect(parseControllerMessage(input({ steering: -9, throttle: 3, brake: -1 }))).toMatchObject({
      steering: -1,
      throttle: 1,
      brake: 0,
    });
  });

  it("rejects missing or extra fields, wrong types, infinite numbers and bad sequence numbers", () => {
    const missing = JSON.stringify({ type: "input", seq: 1, steering: 0, throttle: 0, brake: 0 });
    for (const raw of [
      missing,
      input({ extra: 1 }),
      input({ steering: "left" }),
      input({ handbrake: 1 }),
      input({ throttle: null }),
      input({ seq: -1 }),
      input({ seq: 1.5 }),
      input({ seq: "1" }),
      '{"type":"input","seq":1,"steering":1e999,"throttle":0,"brake":0,"handbrake":false}',
    ]) {
      expect(parseControllerMessage(raw), raw).toBeNull();
    }
  });
});

describe("rate limiter", () => {
  it("allows a burst up to its capacity, then the steady rate", () => {
    const limiter = new RateLimiter(60, 60, 0);
    let allowed = 0;
    for (let i = 0; i < 200; i += 1) if (limiter.take(0)) allowed += 1;
    expect(allowed).toBe(60);
    expect(limiter.take(0)).toBe(false);
    // One second later, another second's worth is allowed.
    let later = 0;
    for (let i = 0; i < 200; i += 1) if (limiter.take(1000)) later += 1;
    expect(later).toBe(60);
  });

  it("allows a phone sending 30 messages a second without dropping any", () => {
    const limiter = new RateLimiter(INPUT.maxMessagesPerSecond, INPUT.maxMessagesPerSecond, 0);
    for (let t = 0; t < 10_000; t += INPUT.sendIntervalMs) {
      expect(limiter.take(t)).toBe(true);
    }
  });
});

describe("phone input in the game", () => {
  it("uses the phone's latest controls while they are fresh", () => {
    const phone = new PhoneInput();
    phone.set({ steering: 0.4, throttle: 1, brake: 0, handbrake: true }, 1000);
    expect(phone.read(1500)).toEqual({ steer: 0.4, throttle: 1, brake: 0, handbrake: true });
    expect(phone.isFresh(1000 + INPUT.neutralTimeoutMs)).toBe(true);
  });

  it("goes neutral 1.5 s after the last message, so a dropped phone never holds the throttle", () => {
    const phone = new PhoneInput();
    phone.set({ steering: 1, throttle: 1, brake: 0, handbrake: false }, 1000);
    expect(phone.read(1000 + INPUT.neutralTimeoutMs + 1)).toEqual(NEUTRAL_INPUT);
    expect(phone.isFresh(1000 + INPUT.neutralTimeoutMs + 1)).toBe(false);
  });

  it("goes neutral at once when cleared (phone disconnected)", () => {
    const phone = new PhoneInput();
    phone.set({ steering: 1, throttle: 1, brake: 0, handbrake: false }, 1000);
    phone.clear();
    expect(phone.read(1001)).toEqual(NEUTRAL_INPUT);
  });

  it("gives neutral before any phone message arrives", () => {
    expect(new PhoneInput().read(0)).toEqual(NEUTRAL_INPUT);
  });

  it("lets keyboard and phone both drive", () => {
    const keyboard = { throttle: 0, brake: 1, steer: -1, handbrake: false };
    const phone = { throttle: 1, brake: 0, steer: 0.5, handbrake: true };
    expect(mergeInputs(keyboard, phone)).toEqual({ throttle: 1, brake: 1, steer: -0.5, handbrake: true });
    expect(mergeInputs({ ...keyboard, steer: 1 }, { ...phone, steer: 1 }).steer).toBe(1);
    expect(mergeInputs(NEUTRAL_INPUT, NEUTRAL_INPUT)).toEqual(NEUTRAL_INPUT);
  });

  it("parses input messages for the game page and leaves the link state alone", () => {
    const message = parseServerToHost('{"type":"input","steering":2,"throttle":1,"brake":0,"handbrake":false}');
    expect(message).toEqual({ type: "input", steering: 1, throttle: 1, brake: 0, handbrake: false });
    expect(parseServerToHost('{"type":"input","steering":"x","throttle":1,"brake":0,"handbrake":false}')).toBeNull();
    expect(nextState({ kind: "connected" }, message!, 0)).toEqual({ kind: "connected" });
  });
});

describe("steering by thumb drag", () => {
  const width = 400;

  it("is straight ahead with no drag and inside the dead zone", () => {
    expect(steerFromDrag(0, width)).toBe(0);
    expect(steerFromDrag(width * FULL_LOCK_DRAG * STEER_DEADZONE * 0.9, width)).toBe(0);
  });

  it("reaches full lock at 35% of the area's width, right positive and left negative", () => {
    expect(steerFromDrag(width * FULL_LOCK_DRAG, width)).toBeCloseTo(1, 10);
    expect(steerFromDrag(-width * FULL_LOCK_DRAG, width)).toBeCloseTo(-1, 10);
    expect(steerFromDrag(width * 2, width)).toBe(1);
  });

  it("grows smoothly from the edge of the dead zone", () => {
    const justOutside = steerFromDrag(width * FULL_LOCK_DRAG * (STEER_DEADZONE + 0.001), width);
    expect(justOutside).toBeGreaterThan(0);
    expect(justOutside).toBeLessThan(0.01);
    expect(steerFromDrag(width * FULL_LOCK_DRAG * 0.52, width)).toBeCloseTo(0.5, 2);
  });

  it("handles a zero-width area safely", () => {
    expect(steerFromDrag(50, 0)).toBe(0);
  });
});

describe("input sender (phone side)", () => {
  function setup() {
    let now = 0;
    const sent: InputMessage[] = [];
    const sender = new InputSender((m) => sent.push(m), () => now);
    return { sender, sent, advance: (ms: number) => (now += ms) };
  }

  it("sends straight away on the first tick, then only changes", () => {
    const { sender, sent, advance } = setup();
    expect(sender.tick()).toBe(true);
    advance(INPUT.sendIntervalMs);
    expect(sender.tick()).toBe(false);
    sender.update({ ...NEUTRAL_DRIVE, throttle: 1 });
    expect(sender.tick()).toBe(true);
    expect(sent.map((m) => m.throttle)).toEqual([0, 1]);
  });

  it("repeats the current controls every 500 ms as a heartbeat", () => {
    const { sender, sent, advance } = setup();
    sender.tick();
    for (let t = 0; t < 1600; t += INPUT.sendIntervalMs) {
      advance(INPUT.sendIntervalMs);
      sender.tick();
    }
    // First message plus one heartbeat about every 500 ms (3 in 1.6 s).
    expect(sent.length).toBe(4);
  });

  it("numbers messages in order", () => {
    const { sender, sent } = setup();
    sender.tick();
    sender.update({ ...NEUTRAL_DRIVE, steering: 0.3 });
    sender.tick();
    sender.update({ ...NEUTRAL_DRIVE, steering: -0.3 });
    sender.tick();
    expect(sent.map((m) => m.seq)).toEqual([1, 2, 3]);
  });

  it("heartbeats keep well inside the game's 1.5 s neutral timeout", () => {
    expect(INPUT.heartbeatMs * 2).toBeLessThan(INPUT.neutralTimeoutMs);
  });
});
