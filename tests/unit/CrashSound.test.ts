import { describe, expect, it } from "vitest";
import {
  CrashSound,
  MAX_CRASHES,
  OFFSET_MAX,
  OFFSET_MIN,
  crashPlan,
  crashesToCut,
  type CrashLayer,
  type CrashPart,
  type CrashPlan,
} from "../../src/audio/CrashSound";
import type { Obstacle } from "../../src/physics/AccidentImpact";
import { seededRandom } from "../../src/world/Random";

const OBSTACLES: readonly Obstacle[] = ["building", "car", "tree", "pole"];
const PARTS: readonly CrashPart[] = ["front", "rear", "left", "right"];

const plan = (what: Obstacle, s: number, seed = 1, opts = {}): CrashPlan =>
  crashPlan(what, s, opts, seededRandom(seed));

/** Loudest peak of a layer's voices, times the layer gain. */
const peak = (l: CrashLayer) => l.gain * Math.max(...l.voices.map((v) => v.gain));
const tones = (l: CrashLayer) => l.voices.filter((v) => v.kind === "tone");
const lowestTone = (l: CrashLayer) => Math.min(...tones(l).map((v) => v.hz));

function allNumbers(value: unknown, out: number[] = []): number[] {
  if (typeof value === "number") out.push(value);
  else if (Array.isArray(value)) for (const v of value) allNumbers(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) allNumbers(v, out);
  return out;
}

describe("crashPlan: two parts, one late", () => {
  it("always has the car's bodywork and the object, the car first", () => {
    for (const what of OBSTACLES) {
      const p = plan(what, 0.7);
      expect(p.car.source).toBe("car");
      expect(p.object.source).toBe("object");
      expect(p.car.voices.length).toBeGreaterThan(2);
      expect(p.object.voices.length).toBeGreaterThan(1);
      expect(p.car.startsAt).toBe(0);
      expect(p.object.startsAt).toBe(p.offset);
    }
  });

  it("puts a clear, varying gap of 60 to 180 ms between them", () => {
    const offsets = new Set<number>();
    for (let seed = 1; seed <= 200; seed += 1) {
      for (const s of [0, 0.3, 0.7, 1]) {
        const p = plan(OBSTACLES[seed % 4]!, s, seed);
        expect(p.offset).toBeGreaterThanOrEqual(OFFSET_MIN);
        expect(p.offset).toBeLessThanOrEqual(OFFSET_MAX);
        expect(p.offset).toBeGreaterThan(0.05);
        offsets.add(Math.round(p.offset * 1000));
      }
    }
    expect(offsets.size).toBeGreaterThan(20);
  });

  it("answers a little sooner for harder hits (on average)", () => {
    let soft = 0;
    let hard = 0;
    for (let seed = 1; seed <= 100; seed += 1) {
      soft += plan("building", 0.1, seed).offset;
      hard += plan("building", 1, seed).offset;
    }
    expect(hard).toBeLessThan(soft);
  });

  it("is the same for the same seed and different for another", () => {
    expect(plan("tree", 0.8, 42, { knockedDown: true })).toEqual(plan("tree", 0.8, 42, { knockedDown: true }));
    expect(plan("car", 0.6, 1)).not.toEqual(plan("car", 0.6, 2));
  });
});

describe("crashPlan: the car's part", () => {
  it("defaults to the front, so the two-argument call is unchanged", () => {
    expect(plan("building", 0.5, 3).part).toBe("front");
    expect(plan("building", 0.5, 3)).toEqual(plan("building", 0.5, 3, { part: "front" }));
    expect(plan("building", 0.5, 3, { part: undefined })).toEqual(plan("building", 0.5, 3));
  });

  it("changes the car layer: front heavy, rear lighter and hollower, side a low door boom", () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const front = plan("building", 0.8, seed, { part: "front" }).car;
      const rear = plan("building", 0.8, seed, { part: "rear" }).car;
      const left = plan("building", 0.8, seed, { part: "left" }).car;
      expect(peak(rear)).toBeLessThan(peak(front));
      expect(lowestTone(rear)).toBeGreaterThan(lowestTone(front));
      expect(tones(rear).some((v) => v.kind === "tone" && v.wave === "triangle")).toBe(true);
      expect(lowestTone(left)).toBeLessThan(lowestTone(front));
    }
  });

  it("places a side hit on that side", () => {
    expect(plan("pole", 0.5, 7, { part: "left" }).object.pan).toBeLessThan(-0.3);
    expect(plan("pole", 0.5, 7, { part: "right" }).object.pan).toBeGreaterThan(0.3);
    expect(Math.abs(plan("pole", 0.5, 7, { part: "front" }).object.pan)).toBeLessThanOrEqual(0.1);
  });
});

describe("crashPlan: the object", () => {
  it("a building thuds deep and trickles debris after", () => {
    const o = plan("building", 1).object;
    expect(lowestTone(o)).toBeLessThan(110);
    const grains = o.voices.filter((v) => v.kind === "noise" && v.filter === "bandpass" && v.at >= 0.1);
    expect(grains.length).toBeGreaterThanOrEqual(5);
    expect(o.duration).toBeGreaterThan(0.6);
  });

  it("another car booms and breaks glass on a real hit", () => {
    const o = plan("car", 0.8).object;
    expect(o.voices.some((v) => v.envelope === "crunch")).toBe(true);
    expect(o.voices.filter((v) => v.kind === "tone" && v.hz > 2500).length).toBeGreaterThan(2);
  });

  it("a lamp post rings with inharmonic partials, the high ones dying first", () => {
    const ring = tones(plan("pole", 1).object)
      .filter((v) => v.hz > 300)
      .sort((a, b) => a.hz - b.hz);
    expect(ring.length).toBeGreaterThanOrEqual(4);
    const base = ring[0]!.hz;
    expect(ring.some((v) => Math.abs(v.hz / base - Math.round(v.hz / base)) > 0.1)).toBe(true);
    expect(ring[ring.length - 1]!.seconds).toBeLessThan(ring[0]!.seconds);
  });

  it("a tree knocks and rustles; it cracks and creaks only when hit hard", () => {
    const soft = plan("tree", 0.2).object;
    const hard = plan("tree", 0.9).object;
    expect(hard.voices.some((v) => v.kind === "tone" && v.wave === "sawtooth")).toBe(true);
    expect(soft.voices.some((v) => v.kind === "tone" && v.wave === "sawtooth")).toBe(false);
  });
});

describe("crashPlan: knocked down", () => {
  it("adds the landing 0.4 to 0.8 s after the object's hit, for trees and posts", () => {
    for (const what of ["tree", "pole"] as const) {
      for (let seed = 1; seed <= 30; seed += 1) {
        const up = plan(what, 0.8, seed);
        const down = plan(what, 0.8, seed, { knockedDown: true });
        expect(up.landingAt).toBeNull();
        expect(down.knockedDown).toBe(true);
        const fall = down.landingAt! - down.offset;
        expect(fall).toBeGreaterThanOrEqual(0.4);
        expect(fall).toBeLessThanOrEqual(0.8);
        // There is sound at the landing, and the whole crash lasts past it.
        expect(down.object.voices.some((v) => Math.abs(v.at - fall) < 1e-9)).toBe(true);
        expect(down.object.voices.length).toBeGreaterThan(up.object.voices.length);
        expect(down.duration).toBeGreaterThan(down.landingAt! + 0.1);
      }
    }
  });

  it("is ignored for buildings and cars, which never fall", () => {
    for (const what of ["building", "car"] as const) {
      const p = plan(what, 1, 5, { knockedDown: true });
      expect(p.knockedDown).toBe(false);
      expect(p.landingAt).toBeNull();
    }
  });
});

describe("crashPlan: strength", () => {
  it("a harder hit is louder and longer", () => {
    for (const what of OBSTACLES) {
      for (const part of PARTS) {
        const soft = plan(what, 0.2, 9, { part });
        const hard = plan(what, 1, 9, { part });
        expect(hard.car.gain).toBeGreaterThan(soft.car.gain);
        expect(hard.object.gain).toBeGreaterThan(soft.object.gain);
        expect(hard.duration).toBeGreaterThan(soft.duration);
      }
    }
  });

  it("a harder hit crunches brighter and adds glass", () => {
    const crunchHz = (p: CrashPlan) =>
      Math.max(...p.car.voices.filter((v) => v.envelope === "crunch" && v.kind === "noise").map((v) => v.hz));
    expect(crunchHz(plan("building", 1, 4))).toBeGreaterThan(crunchHz(plan("building", 0.1, 4)));
    const glass = (p: CrashPlan) => p.car.voices.filter((v) => v.kind === "tone" && v.hz >= 4000).length;
    expect(glass(plan("building", 1, 4))).toBeGreaterThan(0);
    expect(glass(plan("building", 0.2, 4))).toBe(0);
  });

  it("copes with out-of-range strength and a bad random source, never NaN", () => {
    expect(plan("car", 5, 3)).toEqual(plan("car", 1, 3));
    expect(plan("car", Number.NaN, 3)).toEqual(plan("car", 0, 3));
    const bad = crashPlan("tree", 0.7, { knockedDown: true }, () => Number.NaN);
    for (const p of [bad, ...OBSTACLES.flatMap((w) => [plan(w, 0, 1, { knockedDown: true }), plan(w, 1, 2, { part: "left" })])]) {
      const numbers = allNumbers(p);
      expect(numbers.every((n) => Number.isFinite(n))).toBe(true);
      for (const v of [...p.car.voices, ...p.object.voices]) {
        expect(v.seconds).toBeGreaterThan(0);
        expect(v.gain).toBeGreaterThanOrEqual(0);
        expect(v.gain).toBeLessThanOrEqual(1);
        expect(v.at).toBeGreaterThanOrEqual(0);
        if (v.envelope === "crunch") expect(v.flutter.length).toBeGreaterThanOrEqual(4);
      }
      expect(p.wet).toBeGreaterThan(0);
      expect(p.wet).toBeLessThan(0.5);
    }
  });
});

describe("crashesToCut", () => {
  it("keeps at most three crashes sounding", () => {
    expect(MAX_CRASHES).toBe(3);
    expect(crashesToCut([], 0)).toBe(0);
    expect(crashesToCut([5, 5], 1)).toBe(0);
    expect(crashesToCut([5, 5, 5], 1)).toBe(1);
    expect(crashesToCut([5, 5, 5, 5], 1)).toBe(2);
    // Finished ones do not count.
    expect(crashesToCut([0.5, 0.8, 5], 1)).toBe(0);
  });
});

// ------------------------------------------------------------------ playback on a fake context

class FakeParam {
  value = 0;
  readonly calls: number[] = [];
  setValueAtTime(v: number) {
    this.calls.push(v);
  }
  linearRampToValueAtTime(v: number) {
    this.calls.push(v);
  }
  exponentialRampToValueAtTime(v: number) {
    if (!(v > 0)) throw new RangeError("exponential ramp to a non-positive value");
    this.calls.push(v);
  }
  setTargetAtTime(v: number) {
    this.calls.push(v);
  }
  cancelScheduledValues() {}
}

class FakeNode {
  connections = 0;
  connect() {
    this.connections += 1;
  }
  disconnect() {
    this.connections = 0;
  }
}

class FakeSource extends FakeNode {
  stops: number[] = [];
  onended: (() => void) | null = null;
  start() {}
  stop(at: number) {
    this.stops.push(at);
  }
}

function fakeContext() {
  const sources: FakeSource[] = [];
  const src = <T extends FakeSource>(s: T): T => {
    sources.push(s);
    return s;
  };
  const ctx = {
    currentTime: 0,
    sampleRate: 48000,
    createGain: () => Object.assign(new FakeNode(), { gain: new FakeParam() }),
    createDelay: () => Object.assign(new FakeNode(), { delayTime: new FakeParam() }),
    createBiquadFilter: () =>
      Object.assign(new FakeNode(), { type: "lowpass", frequency: new FakeParam(), Q: new FakeParam() }),
    createStereoPanner: () => Object.assign(new FakeNode(), { pan: new FakeParam() }),
    createBuffer: (_c: number, length: number) => {
      const data = new Float32Array(length);
      return { duration: length / 48000, getChannelData: () => data };
    },
    createBufferSource: () => src(Object.assign(new FakeSource(), { buffer: null })),
    createOscillator: () => src(Object.assign(new FakeSource(), { type: "sine", frequency: new FakeParam() })),
    createConstantSource: () => src(Object.assign(new FakeSource(), { offset: new FakeParam() })),
  };
  return { ctx, sources };
}

describe("CrashSound playback", () => {
  it("schedules every voice, and cuts the oldest when a fourth crash starts", () => {
    const { ctx, sources } = fakeContext();
    const sound = new CrashSound(ctx as unknown as AudioContext, new FakeNode() as unknown as AudioNode, 0.5);
    const first = plan("tree", 1, 1, { knockedDown: true });
    sound.play(first);
    const firstSources = sources.slice();
    // Every voice plus the clean-up source.
    expect(firstSources.length).toBe(first.car.voices.length + first.object.voices.length + 1);
    sound.play(plan("pole", 1, 2));
    sound.play(plan("car", 1, 3));
    expect(firstSources.every((s) => s.stops.length === 1)).toBe(true);
    sound.play(plan("building", 1, 4));
    // The first crash is cut short: anything still due to play past the cut gets an earlier stop,
    // and nothing is ever stopped later than first scheduled.
    const cut = firstSources.filter((s) => s.stops.length === 2);
    expect(cut.length).toBeGreaterThan(firstSources.length / 2);
    expect(cut.every((s) => s.stops[1]! < s.stops[0]!)).toBe(true);
    expect(firstSources.every((s) => s.stops.length === 2 || s.stops[0]! <= 0.08)).toBe(true);
  });

  it("unplugs a voice when it ends", () => {
    const { ctx, sources } = fakeContext();
    const sound = new CrashSound(ctx as unknown as AudioContext, new FakeNode() as unknown as AudioNode, 0.5);
    sound.play(plan("building", 0.5, 1));
    const s = sources[0]!;
    expect(s.connections).toBe(1);
    s.onended?.();
    expect(s.connections).toBe(0);
  });
});
