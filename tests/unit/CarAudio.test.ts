import { describe, expect, it } from "vitest";
import { CarAudio, engineVoice, screechFor } from "../../src/vehicle/CarAudio";

const at = (gear: string, rpmFraction = 0.5, throttle = 1, damage?: number) =>
  engineVoice(damage === undefined ? { gear, rpmFraction, throttle } : { gear, rpmFraction, throttle, damage });

describe("engineVoice", () => {
  it("growls harder in first and second than in fourth and fifth", () => {
    for (const low of ["1", "2"]) {
      for (const high of ["4", "5"]) expect(at(low).growl).toBeGreaterThan(at(high).growl);
    }
  });

  it("whines in first and reverse, a little in second, not in the higher gears", () => {
    expect(at("1").whine).toBeGreaterThan(0.3);
    expect(at("R").whine).toBeGreaterThan(0.3);
    expect(at("2").whine).toBeGreaterThan(0);
    expect(at("2").whine).toBeLessThan(at("1").whine * 0.3);
    for (const gear of ["3", "4", "5", "N"]) expect(at(gear).whine).toBe(0);
  });

  it("fires faster as the revs rise", () => {
    expect(at("3", 0.6).firingHz).toBeGreaterThan(at("3", 0.3).firingHz);
    // Twin-rotor rotary: two exhaust events per eccentric-shaft turn.
    expect(at("3", 0.5).firingHz).toBeCloseTo((4000 / 60) * 2);
  });

  it("sounds mellower (lower cut-off) in the calm gears", () => {
    expect(at("4").cutoffHz).toBeLessThan(at("2").cutoffHz);
    expect(at("4").toneHz).toBeLessThan(at("2").toneHz);
  });

  it("drives the growl harder in first and second than from third up", () => {
    for (const low of ["1", "2"]) {
      for (const high of ["3", "4", "5"]) expect(at(low).drive).toBeGreaterThan(at(high).drive);
    }
  });

  it("idles lumpy and howls smoothly, with sharper, raspier pulses on the throttle", () => {
    const idle = at("N", 0, 0);
    const howl = at("3", 0.85, 1);
    expect(idle.rpm).toBe(850);
    expect(idle.jitter.amp).toBeGreaterThan(howl.jitter.amp * 2);
    expect(idle.jitter.lope).toBeGreaterThan(howl.jitter.lope * 2);
    expect(howl.pulse.width).toBeLessThan(idle.pulse.width);
    expect(howl.pulse.rasp).toBeGreaterThan(idle.pulse.rasp);
    expect(howl.intake).toBeGreaterThan(idle.intake);
    expect(howl.toneHz).toBeGreaterThan(idle.toneHz);
  });

  it("a damaged engine's pulses are more uneven", () => {
    expect(at("3", 0.4, 0.5, 1).jitter.amp).toBeGreaterThan(at("3", 0.4, 0.5, 0).jitter.amp);
  });

  it("sounds the same as before with no damage", () => {
    const none = at("2");
    const zero = at("2", 0.5, 1, 0);
    expect(zero).toEqual(none);
    expect(none.roughness).toBe(0);
    expect(none.burbleDepth).toBeCloseTo(0.25 * none.growl);
    expect(none.detune).toBeCloseTo(0.012);
    expect(none.misfireRate).toBe(0);
  });

  it("runs rougher and quieter as damage grows", () => {
    const fine = at("3", 0.4, 0.5, 0);
    const hurt = at("3", 0.4, 0.5, 0.5);
    const wrecked = at("3", 0.4, 0.5, 1);
    expect(hurt.roughness).toBeGreaterThan(fine.roughness);
    expect(wrecked.burbleDepth).toBeGreaterThan(hurt.burbleDepth);
    expect(hurt.burbleDepth).toBeGreaterThan(fine.burbleDepth);
    expect(wrecked.detune).toBeGreaterThan(fine.detune);
    expect(hurt.volume).toBeLessThan(fine.volume);
    expect(wrecked.volume).toBeLessThan(hurt.volume);
    expect(hurt.misfireRate).toBe(0);
    expect(wrecked.misfireRate).toBeGreaterThan(0);
  });
});

describe("screechFor", () => {
  it("is silent below the slide threshold and full at a big slide", () => {
    expect(screechFor(0)).toBe(0);
    expect(screechFor(1.2)).toBe(0);
    expect(screechFor(4)).toBeGreaterThan(0);
    expect(screechFor(-4)).toBe(screechFor(4));
    expect(screechFor(20)).toBe(1);
  });
});

describe("CarAudio without Web Audio", () => {
  it("does nothing and does not throw", () => {
    const audio = new CarAudio();
    expect(() => audio.crash("building", 1)).not.toThrow();
    expect(() => audio.crash("pole", 0.3)).not.toThrow();
    expect(() => audio.crash("tree", 0.8, { part: "rear", knockedDown: true })).not.toThrow();
    expect(() => audio.crash("car", 0.5, { part: undefined })).not.toThrow();
    expect(() =>
      audio.update({ gear: "2", rpmFraction: 0.4, throttle: 1, running: true, slide: 3, damage: 0.8 }),
    ).not.toThrow();
    expect(() => audio.tick(true)).not.toThrow();
  });

  it("accepts every ignition state, and none", () => {
    const audio = new CarAudio();
    const base = { gear: "N", rpmFraction: 0, throttle: 0, running: true, slide: 0 } as const;
    for (const ignition of ["off", "cranking", "running", "off"] as const) {
      expect(() => audio.update({ ...base, ignition })).not.toThrow();
    }
    expect(() => audio.update(base)).not.toThrow();
  });
});
