import { describe, expect, it } from "vitest";
import { SLAB_LENGTH, TREAD_PITCH, TyreSound, tyreVoice } from "../../src/audio/TyreSound";
import { GROUNDS } from "../../src/world/Ground";

describe("tyreVoice", () => {
  it("is silent when the car is still, on every ground", () => {
    for (const ground of GROUNDS) {
      const v = tyreVoice(0, ground, 0);
      expect(v.roar + v.hiss + v.hum + v.concrete + v.swish + v.rumble, ground).toBe(0);
      expect(v.clumps + v.joints, ground).toBe(0);
    }
  });

  it("on asphalt, roars louder and brighter as the speed rises, with a little tread hum", () => {
    const slow = tyreVoice(5, "asphalt", 0);
    const fast = tyreVoice(28, "asphalt", 0);
    expect(fast.roar).toBeGreaterThan(slow.roar);
    expect(fast.roarHz).toBeGreaterThan(slow.roarHz);
    expect(fast.hiss).toBeGreaterThan(slow.hiss);
    expect(slow.hum).toBeGreaterThan(0);
    expect(slow.hum).toBeLessThan(slow.roar);
    expect(fast.humHz).toBeCloseTo(28 / TREAD_PITCH, 6);
    expect(fast.swish + fast.concrete + fast.clumps + fast.joints).toBe(0);
  });

  it("on paving, sounds harsher than asphalt and ticks over the slab joints", () => {
    const road = tyreVoice(10, "asphalt", 0);
    const paving = tyreVoice(10, "sidewalk", 0);
    expect(paving.concrete).toBeGreaterThan(0);
    expect(paving.roarHz).toBeGreaterThan(road.roarHz);
    expect(paving.hiss).toBeGreaterThan(road.hiss);
    expect(paving.joints).toBeCloseTo(10 / SLAB_LENGTH, 6);
    expect(paving.swish).toBe(0);
  });

  it("on grass, swishes and rumbles with clumps, and has no road hiss or roar", () => {
    const grass = tyreVoice(15, "grass", 0);
    expect(grass.roar).toBe(0);
    expect(grass.hiss).toBe(0);
    expect(grass.hum).toBe(0);
    expect(grass.concrete).toBe(0);
    expect(grass.swish).toBeGreaterThan(0.3);
    expect(grass.rumble).toBeGreaterThan(0.2);
    expect(grass.clumps).toBeGreaterThan(1);
    expect(tyreVoice(25, "grass", 0).swish).toBeGreaterThan(tyreVoice(5, "grass", 0).swish);
  });

  it("gets louder when sliding, more so on grass", () => {
    const grip = tyreVoice(12, "grass", 0);
    const slide = tyreVoice(12, "grass", 5);
    expect(slide.swish).toBeGreaterThan(grip.swish);
    expect(slide.rumble).toBeGreaterThan(grip.rumble);
    expect(tyreVoice(12, "asphalt", 5).roar).toBeGreaterThan(tyreVoice(12, "asphalt", 0).roar);
  });

  it("keeps every level between 0 and 1, even at silly speeds and slides", () => {
    for (const ground of GROUNDS) {
      for (const [speed, slide] of [
        [-8, 0],
        [80, 20],
        [35, -12],
        [0.1, 0],
      ] as const) {
        const v = tyreVoice(speed, ground, slide);
        for (const level of [v.roar, v.hiss, v.hum, v.concrete, v.swish, v.rumble]) {
          expect(level).toBeGreaterThanOrEqual(0);
          expect(level).toBeLessThanOrEqual(1);
        }
        for (const value of Object.values(v)) expect(Number.isFinite(value)).toBe(true);
      }
    }
  });

  it("is quiet when barely creeping, so a parked car makes no tyre noise", () => {
    expect(tyreVoice(0.2, "asphalt", 0).roar).toBe(0);
    expect(tyreVoice(0.5, "asphalt", 0).roar).toBeLessThan(tyreVoice(5, "asphalt", 0).roar / 3);
  });
});

describe("TyreSound without Web Audio", () => {
  it("does nothing and does not throw", () => {
    const sound = new TyreSound();
    expect(() => {
      sound.update({ speed: 20, ground: "grass", slide: 1 });
      sound.update({ speed: 20, ground: "asphalt", slide: 0, running: false });
      sound.curbBump(0.8);
    }).not.toThrow();
  });
});
