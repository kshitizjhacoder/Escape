import { describe, expect, it } from "vitest";
import { intakeFor, jitterFor, pulseShape } from "../../src/audio/EngineModel";
import { EngineSynth, type SynthControls } from "../../src/audio/EngineSynth";

const SR = 48000;
/** Revs well past the redline, to stress the synthesiser. */
const REDLINE_OVER = 12000;

/** Controls for a healthy engine at `rpm` and `load`, as CarAudio sends them. */
function controls(rpm: number, load: number, extra: Partial<SynthControls> = {}): Partial<SynthControls> {
  const j = jitterFor(rpm);
  const p = pulseShape(load, rpm);
  return {
    rpm,
    load,
    fire: 1,
    jitterAmp: j.amp,
    jitterTime: j.time,
    lope: j.lope,
    wander: j.wander,
    width: p.width,
    strength: p.strength,
    rasp: p.rasp,
    drive: 2.5,
    intake: intakeFor(load, rpm),
    ...extra,
  };
}

function run(c: Partial<SynthControls>, seconds = 1, seed = 7) {
  const synth = new EngineSynth(SR, seed);
  const strengths: number[] = [];
  const intervals: number[] = [];
  synth.onEvent = (s, i) => {
    strengths.push(s);
    intervals.push(i);
  };
  synth.set(c);
  synth.snap();
  const out = new Float32Array(Math.round(SR * seconds));
  synth.render(out);
  const settled = out.subarray(Math.round(SR * 0.1));
  let sum = 0;
  let peak = 0;
  for (const x of settled) {
    sum += x * x;
    peak = Math.max(peak, Math.abs(x));
  }
  return { synth, out, rms: Math.sqrt(sum / settled.length), peak, strengths, intervals };
}

/** Spread divided by mean. */
function variation(xs: readonly number[]): number {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  return sd / mean;
}

describe("EngineSynth", () => {
  it("fires two exhaust events per shaft turn", () => {
    expect(run(controls(850, 0), 2).synth.events).toBeGreaterThan(53);
    expect(run(controls(850, 0), 2).synth.events).toBeLessThan(61);
    expect(run(controls(6000, 1), 1).synth.events).toBeGreaterThan(190);
    expect(run(controls(6000, 1), 1).synth.events).toBeLessThan(210);
  });

  it("is lumpy at idle and even at high revs (the rotary's idle)", () => {
    const idle = run(controls(850, 0), 3);
    const high = run(controls(7000, 1), 1);
    expect(variation(idle.strengths)).toBeGreaterThan(variation(high.strengths) * 2);
    expect(variation(idle.intervals)).toBeGreaterThan(variation(high.intervals) * 2);
  });

  it("is louder on the throttle at high revs than at idle, and never clips", () => {
    const idle = run(controls(850, 0));
    const howl = run(controls(7000, 1));
    expect(howl.rms).toBeGreaterThan(idle.rms);
    expect(idle.rms).toBeGreaterThan(0.03);
    for (const r of [idle, howl, run(controls(REDLINE_OVER, 1, { drive: 10, starter: 1, pop: 1 }))]) {
      expect(r.peak).toBeLessThanOrEqual(1);
      expect(r.out.every(Number.isFinite)).toBe(true);
    }
  });

  it("is silent when stopped, but the starter can be heard", () => {
    expect(run(controls(0, 0)).rms).toBeLessThan(1e-4);
    expect(run(controls(0, 0, { starter: 1 })).rms).toBeGreaterThan(0.01);
  });

  it("only chuffs when nothing fires (switched off or misfiring)", () => {
    const dead = run(controls(1500, 0, { fire: 0 }));
    expect(dead.synth.fired).toBe(0);
    expect(dead.synth.events).toBeGreaterThan(0);
    expect(dead.rms).toBeLessThan(run(controls(1500, 0)).rms);
  });

  it("pops on the overrun only when asked", () => {
    expect(run(controls(6500, 0, { pop: 0 })).synth.pops).toBe(0);
    expect(run(controls(6500, 0, { pop: 0.05 })).synth.pops).toBeGreaterThan(0);
  });

  it("ignores bad values and repeats with the same seed", () => {
    const a = run({ ...controls(3000, 0.5) }, 0.2, 3);
    const synth = new EngineSynth(SR, 3);
    synth.set(controls(3000, 0.5));
    synth.set({ rpm: Number.NaN, load: Number.POSITIVE_INFINITY });
    synth.snap();
    const out = new Float32Array(a.out.length);
    synth.render(out);
    expect(Array.from(out)).toEqual(Array.from(a.out));
  });

  it("glides to new revs instead of jumping", () => {
    const synth = new EngineSynth(SR, 5);
    synth.set(controls(1000, 0));
    synth.snap();
    synth.render(new Float32Array(SR / 10));
    synth.set(controls(7000, 1));
    const before = synth.events;
    synth.render(new Float32Array(SR / 50)); // 20 ms: still well below 7000 rpm
    const fast = (7000 / 60) * 2 * 0.02;
    expect(synth.events - before).toBeLessThan(fast);
  });
});

