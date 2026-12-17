import { describe, expect, it } from "vitest";
import { FixedTimestepLoop } from "../../src/core/GameLoop";

const STEP = 1 / 60;
const MAX = 0.25;

describe("FixedTimestepLoop", () => {
  it("runs one step for one step of elapsed time", () => {
    const loop = new FixedTimestepLoop(STEP, MAX);
    expect(loop.advance(STEP)).toBe(1);
  });

  it("runs no steps for a frame shorter than one step, then carries the remainder", () => {
    const loop = new FixedTimestepLoop(STEP, MAX);
    expect(loop.advance(STEP / 2)).toBe(0);
    expect(loop.advance(STEP / 2)).toBe(1);
  });

  it("gives the same total number of steps at 30 FPS and at 144 FPS for the same elapsed time", () => {
    const seconds = 2;
    const at30 = new FixedTimestepLoop(STEP, MAX);
    const at144 = new FixedTimestepLoop(STEP, MAX);

    let steps30 = 0;
    for (let i = 0; i < seconds * 30; i += 1) {
      steps30 += at30.advance(1 / 30);
    }
    let steps144 = 0;
    for (let i = 0; i < seconds * 144; i += 1) {
      steps144 += at144.advance(1 / 144);
    }

    expect(steps30).toBeGreaterThanOrEqual(seconds * 60 - 1);
    expect(steps30).toBeLessThanOrEqual(seconds * 60);
    expect(Math.abs(steps30 - steps144)).toBeLessThanOrEqual(1);
  });

  it("clamps very long frames so a hidden tab does not cause a burst of steps", () => {
    const loop = new FixedTimestepLoop(STEP, MAX);
    const steps = loop.advance(10);
    expect(steps).toBeLessThanOrEqual(Math.floor(MAX / STEP));
  });

  it("rejects invalid frame times", () => {
    const loop = new FixedTimestepLoop(STEP, MAX);
    expect(() => loop.advance(-1)).toThrow(RangeError);
    expect(() => loop.advance(Number.NaN)).toThrow(RangeError);
  });

  it("rejects an invalid configuration", () => {
    expect(() => new FixedTimestepLoop(0, MAX)).toThrow(RangeError);
    expect(() => new FixedTimestepLoop(STEP, STEP / 2)).toThrow(RangeError);
  });

  it("reset clears the leftover time", () => {
    const loop = new FixedTimestepLoop(STEP, MAX);
    loop.advance(STEP * 0.9);
    loop.reset();
    expect(loop.advance(STEP * 0.5)).toBe(0);
  });
});
