import { describe, expect, it } from "vitest";
import { FULL_LOCK_DRAG, InputSender, type InputMessage, STEER_DEADZONE, steerFromDrag } from "../../controller/controls";
import { RateLimiter } from "../../src/net/RateLimiter";
import { mergeInputs, PhoneInput } from "../../src/net/PhoneInput";
import { parseServerToController, viewAfter } from "../../controller/pairingClient";
import { nextState, parseServerToHost, smoothDelay } from "../../src/net/PhoneLink";
import {
  INPUT,
  InputSequencer,
  NEUTRAL_DRIVE,
  PEER,
  parseControllerMessage,
  parseGameToPhone,
  parseHostMessage,
  parsePhoneToGame,
  parseSignal,
} from "../../src/net/protocol";
import { NEUTRAL_INPUT } from "../../src/vehicle/VehiclePhysics";

const input = (fields: Record<string, unknown>): string =>
  JSON.stringify({ type: "input", seq: 1, steering: 0, throttle: 0, brake: 0, handbrake: false, horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false, ...fields });

describe("phone input messages (server side)", () => {
  it("accepts a complete input message", () => {
    expect(parseControllerMessage(input({ seq: 7, steering: -0.5, throttle: 1 }))).toEqual({
      type: "input",
      seq: 7,
      steering: -0.5,
      throttle: 1,
      brake: 0,
      handbrake: false,
      horn: false,
      lights: false,
      engine: false,
      indicator: "off", shiftUp: false, shiftDown: false, manual: false,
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
      '{"type":"input","seq":1,"steering":1e999,"throttle":0,"brake":0,"handbrake":false,"horn":false,"lights":false,"engine":false,"indicator":"off","shiftUp":false,"shiftDown":false,"manual":false}',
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
    phone.set({ steering: 0.4, throttle: 1, brake: 0, handbrake: true, horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false }, 1000);
    expect(phone.read(1500)).toEqual({ steer: 0.4, throttle: 1, brake: 0, handbrake: true });
    expect(phone.isFresh(1000 + INPUT.neutralTimeoutMs)).toBe(true);
  });

  it("goes neutral 1.5 s after the last message, so a dropped phone never holds the throttle", () => {
    const phone = new PhoneInput();
    phone.set({ steering: 1, throttle: 1, brake: 0, handbrake: false, horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false }, 1000);
    expect(phone.read(1000 + INPUT.neutralTimeoutMs + 1)).toEqual(NEUTRAL_INPUT);
    expect(phone.isFresh(1000 + INPUT.neutralTimeoutMs + 1)).toBe(false);
  });

  it("goes neutral at once when cleared (phone disconnected)", () => {
    const phone = new PhoneInput();
    phone.set({ steering: 1, throttle: 1, brake: 0, handbrake: false, horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false }, 1000);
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
    const message = parseServerToHost('{"type":"input","seq":3,"steering":2,"throttle":1,"brake":0,"handbrake":false,"horn":false,"lights":false,"engine":false,"indicator":"off","shiftUp":false,"shiftDown":false,"manual":false}');
    expect(message).toEqual({ type: "input", seq: 3, steering: 1, throttle: 1, brake: 0, handbrake: false, horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false });
    expect(parseServerToHost('{"type":"input","seq":3,"steering":"x","throttle":1,"brake":0,"handbrake":false,"horn":false,"lights":false,"engine":false,"indicator":"off","shiftUp":false,"shiftDown":false,"manual":false}')).toBeNull();
    // The sequence number is needed to keep the two input paths in order.
    expect(parseServerToHost('{"type":"input","steering":0,"throttle":1,"brake":0,"handbrake":false,"horn":false,"lights":false,"engine":false,"indicator":"off","shiftUp":false,"shiftDown":false,"manual":false}')).toBeNull();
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

describe("direct link (WebRTC) messages", () => {
  it("accepts well-formed setup messages and nothing else", () => {
    expect(parseSignal({ kind: "offer", sdp: "v=0" })).toEqual({ kind: "offer", sdp: "v=0" });
    expect(parseSignal({ kind: "answer", sdp: "v=0" })).toEqual({ kind: "answer", sdp: "v=0" });
    const c = { kind: "candidate", candidate: "candidate:1 1 udp 1 10.0.0.2 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 };
    expect(parseSignal(c)).toEqual(c);
    expect(parseSignal({ ...c, sdpMid: null, sdpMLineIndex: null })).toEqual({ ...c, sdpMid: null, sdpMLineIndex: null });
    expect(parseSignal({ kind: "offer", sdp: "" })).toBeNull();
    expect(parseSignal({ kind: "offer", sdp: "x".repeat(PEER.maxSdpChars + 1) })).toBeNull();
    expect(parseSignal({ kind: "offer", sdp: "v=0", more: true })).toBeNull();
    expect(parseSignal({ ...c, sdpMLineIndex: -1 })).toBeNull();
    expect(parseSignal({ ...c, candidate: "x".repeat(PEER.maxCandidateChars + 1) })).toBeNull();
    expect(parseSignal("offer")).toBeNull();
    expect(parseSignal(null)).toBeNull();
  });

  it("parses the game page's messages to the server: setup and pings only", () => {
    expect(parseHostMessage('{"type":"ping","t":12.5}')).toEqual({ type: "ping", t: 12.5 });
    expect(parseHostMessage('{"type":"signal","signal":{"kind":"answer","sdp":"v=0"}}')).toEqual({
      type: "signal",
      signal: { kind: "answer", sdp: "v=0" },
    });
    expect(parseHostMessage('{"type":"ping","t":-1}')).toBeNull();
    expect(parseHostMessage('{"type":"input","seq":1,"steering":0,"throttle":0,"brake":0,"handbrake":false,"horn":false,"lights":false,"engine":false,"indicator":"off","shiftUp":false,"shiftDown":false,"manual":false}')).toBeNull();
  });

  it("accepts only driving input and ping answers from the phone's data channel", () => {
    expect(parsePhoneToGame('{"type":"pong","t":5}')).toEqual({ type: "pong", t: 5 });
    expect(parsePhoneToGame('{"type":"input","seq":2,"steering":0.5,"throttle":3,"brake":0,"handbrake":true,"horn":false,"lights":false,"engine":false,"indicator":"off","shiftUp":false,"shiftDown":false,"manual":false}')).toEqual({
      type: "input",
      seq: 2,
      steering: 0.5,
      throttle: 1,
      brake: 0,
      handbrake: true,
      horn: false,
      lights: false,
      engine: false,
      indicator: "off", shiftUp: false, shiftDown: false, manual: false,
    });
    expect(parsePhoneToGame('{"type":"pair","code":"123456"}')).toBeNull();
    expect(parsePhoneToGame('{"type":"signal","signal":{"kind":"offer","sdp":"v=0"}}')).toBeNull();
    expect(parseGameToPhone('{"type":"ping","t":7}')).toEqual({ type: "ping", t: 7 });
    expect(parseGameToPhone('{"type":"ping","t":"7"}')).toBeNull();
  });

  it("keeps input from two paths in order: only newer sequence numbers are used", () => {
    const sequencer = new InputSequencer();
    expect([1, 3, 2, 3, 4, 4, 10, 9].map((seq) => sequencer.accept(seq))).toEqual([
      true,
      true,
      false,
      false,
      true,
      false,
      true,
      false,
    ]);
    sequencer.reset();
    expect(sequencer.accept(1)).toBe(true);
  });

  it("sends the full controls on every tick over the data channel, even with no change", () => {
    let now = 0;
    const sent: number[] = [];
    const sender = new InputSender((m) => sent.push(m.seq), () => now);
    sender.everyTick = true;
    for (let i = 0; i < 5; i += 1) {
      sender.tick();
      now += INPUT.sendIntervalMs;
    }
    expect(sent).toEqual([1, 2, 3, 4, 5]);
  });

  it("smooths the measured delay", () => {
    expect(smoothDelay(null, 20)).toBe(20);
    expect(smoothDelay(20, 120)).toBeCloseTo(50, 9);
    let d: number | null = null;
    for (let i = 0; i < 30; i += 1) d = smoothDelay(d, 10);
    expect(d).toBeCloseTo(10, 6);
  });

  it("does not change the phone screen on setup messages or pings", () => {
    const paired = { kind: "paired" } as const;
    expect(viewAfter({ type: "ping", t: 1 }, paired)).toBe(paired);
    expect(viewAfter({ type: "signal", signal: { kind: "answer", sdp: "v=0" } }, paired)).toBe(paired);
    expect(parseServerToController('{"type":"ping","t":3}')).toEqual({ type: "ping", t: 3 });
    expect(parseServerToController('{"type":"signal","signal":{"kind":"offer","sdp":""}}')).toBeNull();
  });
});

describe("horn and lights buttons", () => {
  it("requires the horn and lights fields in every input message", () => {
    const full = { type: "input", seq: 1, steering: 0, throttle: 0, brake: 0, handbrake: false, horn: true, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false };
    expect(parseControllerMessage(JSON.stringify(full))).toMatchObject({ horn: true, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false });
    const { horn: _horn, ...noHorn } = full;
    expect(parseControllerMessage(JSON.stringify(noHorn))).toBeNull();
    expect(parseControllerMessage(JSON.stringify({ ...full, lights: "on" }))).toBeNull();
  });

  it("reads the phone's buttons, and lets go of them when the phone goes quiet", () => {
    const phone = new PhoneInput();
    expect(phone.readButtons(0)).toEqual({ horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false });
    phone.set({ ...NEUTRAL_DRIVE, horn: true, lights: true }, 1000);
    expect(phone.readButtons(1200)).toEqual({ horn: true, lights: true, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false });
    expect(phone.readButtons(1000 + INPUT.neutralTimeoutMs + 1)).toEqual({ horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false });
  });

  it("requires the engine button field, and passes it through", () => {
    const full = { type: "input", seq: 1, steering: 0, throttle: 0, brake: 0, handbrake: false, horn: false, lights: false, engine: true, indicator: "off", shiftUp: false, shiftDown: false, manual: false };
    expect(parseControllerMessage(JSON.stringify(full))).toMatchObject({ engine: true });
    const { engine: _engine, ...noEngine } = full;
    expect(parseControllerMessage(JSON.stringify(noEngine))).toBeNull();
    expect(parseControllerMessage(JSON.stringify({ ...full, engine: 1 }))).toBeNull();
    const phone = new PhoneInput();
    phone.set({ ...NEUTRAL_DRIVE, engine: true }, 1000);
    expect(phone.readButtons(1100).engine).toBe(true);
  });
});
