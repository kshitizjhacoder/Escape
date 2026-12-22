/**
 * Crash sounds in two parts, made with Web Audio (no sound files):
 *
 * - the CAR's own bodywork, heard first: crumpling sheet metal (band-passed noise bursts with a
 *   stuttering "crunch" decay), the plastic bumper cracking, a little glass on strong hits and
 *   loose bits rattling afterwards. Which part of the car hit changes it: the front is heavy,
 *   the rear lighter and hollower, a side is the boom of a door panel.
 * - the OBJECT that was hit, a moment later (60 to 180 ms, sooner for harder hits, a little
 *   random): a building's masonry thud and a trickle of grit; the other car's panel boom and
 *   glass; a tree's woody knock, crack, creak and leaves; a lamp post's hollow metallic ring.
 *   A tree or post that is knocked down swishes as it falls and lands 0.4 to 0.8 s later
 *   (a ground thump and snapping branches, or a clang and a scrape).
 *
 * `crashPlan` is pure (all randomness comes from the `random` passed in), so the timings and
 * recipes are unit-tested. `CrashSound` plays a plan: nodes are built per crash, stopped and
 * unplugged once they have died away, and at most three crashes sound at once.
 */

import type { Obstacle } from "../physics/AccidentImpact";

/** The part of the car that hit. */
export type CrashPart = "front" | "rear" | "left" | "right";

export interface CrashOptions {
  /** Part of the car that hit; missing means the front. */
  readonly part?: CrashPart | undefined;
  /** True when a tree or post was knocked down: adds the fall and the landing. */
  readonly knockedDown?: boolean | undefined;
}

/** How a voice's loudness moves: a struck "hit", a stuttering "crunch", or a "swell" (rise and fall). */
export type Envelope = "hit" | "crunch" | "swell";

interface VoiceBase {
  /** Start, in seconds after its layer starts. */
  readonly at: number;
  readonly seconds: number;
  /** Peak loudness, 0 to 1. */
  readonly gain: number;
  /** Rise time to the peak, in seconds. */
  readonly attack: number;
  readonly envelope: Envelope;
  /** For a crunch: the random loudness jumps on the way down (0.3 to 1). Empty otherwise. */
  readonly flutter: readonly number[];
}

/** Filtered white noise, its filter sweeping from `hz` to `toHz`. */
export interface NoiseVoice extends VoiceBase {
  readonly kind: "noise";
  readonly filter: "bandpass" | "lowpass" | "highpass";
  readonly hz: number;
  readonly toHz: number;
  readonly q: number;
}

/** An oscillator gliding from `hz` to `toHz`, optionally through a low-pass. */
export interface ToneVoice extends VoiceBase {
  readonly kind: "tone";
  readonly wave: "sine" | "triangle" | "sawtooth" | "square";
  readonly hz: number;
  readonly toHz: number;
  readonly lowpassHz: number | null;
}

export type CrashVoice = NoiseVoice | ToneVoice;

/** One of the two parts of a crash. */
export interface CrashLayer {
  readonly source: "car" | "object";
  /** When it starts, in seconds after the crash. */
  readonly startsAt: number;
  /** Loudness of the whole layer. */
  readonly gain: number;
  /** Left (-1) to right (+1), from the driver's seat. */
  readonly pan: number;
  readonly voices: readonly CrashVoice[];
  /** When its last voice has died away, in seconds after the layer starts. */
  readonly duration: number;
}

export interface CrashPlan {
  readonly what: Obstacle;
  readonly part: CrashPart;
  readonly strength: number;
  /** Only ever true for a tree or a post. */
  readonly knockedDown: boolean;
  /** The car's own bodywork: starts at 0. */
  readonly car: CrashLayer;
  /** What was hit: starts `offset` seconds after the car. */
  readonly object: CrashLayer;
  /** Gap between the two parts, 0.06 to 0.18 s. */
  readonly offset: number;
  /** When the knocked-down tree or post hits the ground (seconds after the crash), else null. */
  readonly landingAt: number | null;
  /** How much goes into the short street echo, 0 to 1. */
  readonly wet: number;
  /** When everything has died away, in seconds. */
  readonly duration: number;
}

/** The gap between the car's crunch and the object's answer, in seconds. */
export const OFFSET_MIN = 0.06;
export const OFFSET_MAX = 0.18;
/** At most this many crashes sound at once; the oldest is cut short. */
export const MAX_CRASHES = 3;

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** Builds voices with a little randomness each time, so no two crashes are identical. */
class VoiceMaker {
  constructor(private readonly random: () => number) {}

  /** A random number in [0, 1), safe even if the random source misbehaves. */
  r(): number {
    const v = this.random();
    return Number.isFinite(v) ? Math.min(0.999999, Math.max(0, v)) : 0.5;
  }

  between(min: number, max: number): number {
    return min + (max - min) * this.r();
  }

  /** `x` nudged up or down by up to `by` (0.1 is 10 %). */
  vary(x: number, by: number): number {
    return x * (1 + (this.r() * 2 - 1) * by);
  }

  private base(o: VoiceOpts): VoiceBase {
    const seconds = Math.max(0.01, this.vary(o.seconds, 0.1));
    const envelope = o.envelope ?? "hit";
    const flutter =
      envelope === "crunch"
        ? Array.from({ length: Math.max(4, Math.round(seconds / 0.025)) }, () => 0.3 + 0.7 * this.r())
        : [];
    return {
      at: Math.max(0, o.at ?? 0),
      seconds,
      gain: clamp01(this.vary(o.gain, 0.15)),
      attack: o.attack ?? 0.004,
      envelope,
      flutter,
    };
  }

  noise(o: VoiceOpts & { filter: NoiseVoice["filter"]; hz: number; toHz?: number; q?: number }): NoiseVoice {
    const k = this.vary(1, 0.08);
    return {
      kind: "noise",
      ...this.base(o),
      filter: o.filter,
      hz: o.hz * k,
      toHz: (o.toHz ?? o.hz) * k,
      q: o.q ?? 1,
    };
  }

  tone(o: VoiceOpts & { wave?: ToneVoice["wave"]; hz: number; toHz?: number; lowpassHz?: number }): ToneVoice {
    const k = this.vary(1, o.detune ?? 0.06);
    return {
      kind: "tone",
      ...this.base(o),
      wave: o.wave ?? "sine",
      hz: o.hz * k,
      toHz: (o.toHz ?? o.hz) * k,
      lowpassHz: o.lowpassHz ?? null,
    };
  }
}

interface VoiceOpts {
  at?: number;
  seconds: number;
  gain: number;
  attack?: number;
  envelope?: Envelope;
  /** Pitch randomness of a tone (default 6 %). */
  detune?: number;
}

/** Strength-derived scales: louder, brighter and longer for harder hits. */
interface Scale {
  readonly s: number;
  readonly loud: number;
  readonly long: number;
  readonly bright: number;
}

function scaleFor(s: number): Scale {
  return { s, loud: 0.3 + 0.7 * s, long: 0.5 + 0.5 * s, bright: 0.65 + 0.6 * s };
}

// ------------------------------------------------------------------ the car's own bodywork

function carVoices(m: VoiceMaker, part: CrashPart, { s, long, bright }: Scale): CrashVoice[] {
  const v: CrashVoice[] = [];
  if (part === "front") {
    // Heavy: the engine bay behind the bumper. A deep thump and up to three crumples.
    v.push(m.tone({ seconds: 0.18 + 0.25 * long, gain: 0.95, hz: 88, toHz: 38 }));
    const bursts = 1 + Math.round(2 * s);
    const starts = [0, m.between(0.04, 0.08), m.between(0.1, 0.17)];
    for (let i = 0; i < bursts; i += 1) {
      v.push(
        m.noise({
          at: starts[i] ?? 0,
          seconds: (0.25 + 0.3 * s) * (1 - 0.2 * i),
          gain: 0.6 * (1 - 0.25 * i),
          filter: "bandpass",
          hz: 1500 * bright,
          toHz: 1050 * bright,
          q: 1.4,
          envelope: "crunch",
        }),
      );
    }
    v.push(m.noise({ at: 0.004, seconds: 0.035, gain: 0.35 + 0.2 * s, filter: "bandpass", hz: 3400, q: 2.5 }));
  } else if (part === "rear") {
    // Lighter and hollower: the empty boot booms.
    v.push(m.tone({ seconds: 0.12 + 0.15 * long, gain: 0.6, hz: 125, toHz: 62 }));
    v.push(m.tone({ seconds: 0.18 + 0.15 * long, gain: 0.3, wave: "triangle", hz: 185, toHz: 120, lowpassHz: 700 }));
    const bursts = 1 + Math.round(s);
    for (let i = 0; i < bursts; i += 1) {
      v.push(
        m.noise({
          at: i === 0 ? 0 : m.between(0.05, 0.1),
          seconds: (0.18 + 0.2 * s) * (1 - 0.2 * i),
          gain: 0.42 * (1 - 0.25 * i),
          filter: "bandpass",
          hz: 2100 * bright,
          toHz: 1500 * bright,
          q: 1.8,
          envelope: "crunch",
        }),
      );
    }
    v.push(m.noise({ at: 0.004, seconds: 0.035, gain: 0.45 + 0.2 * s, filter: "bandpass", hz: 3600, q: 2.5 }));
  } else {
    // A side: the low boom of a door panel, an "oil-can" flex, and trim snapping off.
    v.push(m.tone({ seconds: 0.3 + 0.25 * long, gain: 0.95, hz: 58, toHz: 46 }));
    v.push(m.tone({ seconds: 0.25 + 0.2 * long, gain: 0.3, wave: "triangle", hz: 112, toHz: 84, lowpassHz: 500 }));
    v.push(
      m.noise({
        seconds: 0.2 + 0.25 * s,
        gain: 0.45,
        filter: "bandpass",
        hz: 1250 * bright,
        toHz: 900 * bright,
        q: 2,
        envelope: "crunch",
      }),
    );
    v.push(
      m.noise({ at: m.between(0.01, 0.04), seconds: 0.025, gain: 0.2 + 0.2 * s, filter: "highpass", hz: 2500, q: 0.7 }),
    );
  }

  // Glass on strong hits: a short shatter and a few tinkles.
  if (s > 0.55) {
    v.push(m.noise({ at: 0.01, seconds: 0.06, gain: 0.15 * s, filter: "highpass", hz: 6000, q: 0.7 }));
    const tinkles = 2 + Math.round(6 * s);
    for (let i = 0; i < tinkles; i += 1) {
      v.push(
        m.tone({
          at: 0.03 + m.between(0, 0.3),
          seconds: m.between(0.03, 0.1),
          gain: m.between(0.03, 0.08),
          attack: 0.001,
          hz: m.between(4000, 9000),
          detune: 0.01,
        }),
      );
    }
  }

  // Loose bits rattling and settling afterwards.
  const bits = 2 + Math.round(5 * s);
  for (let i = 0; i < bits; i += 1) {
    v.push(
      m.noise({
        at: 0.15 + m.between(0, 0.2 + 0.5 * long),
        seconds: m.between(0.012, 0.035),
        gain: m.between(0.05, 0.12) * (0.5 + 0.5 * s),
        attack: 0.001,
        filter: "bandpass",
        hz: m.between(2200, 5000),
        q: 4,
      }),
    );
  }
  if (s > 0.4) {
    const hz = m.between(260, 360);
    v.push(
      m.tone({ at: m.between(0.2, 0.5), seconds: 0.05, gain: 0.08, wave: "triangle", hz, toHz: hz * 0.9, lowpassHz: 1200 }),
    );
  }
  return v;
}

// ------------------------------------------------------------------ the object that was hit

function buildingVoices(m: VoiceMaker, { s, long, bright }: Scale): CrashVoice[] {
  const v: CrashVoice[] = [
    // Deep masonry thud and the dull body of the wall.
    m.tone({ seconds: 0.18 + 0.3 * long, gain: 1, hz: 95, toHz: 36 }),
    m.noise({ seconds: 0.12 + 0.25 * long, gain: 0.75, filter: "lowpass", hz: 420, toHz: 140, q: 0.9 }),
    // Brick and render cracking.
    m.noise({ seconds: 0.05, gain: 0.25 + 0.3 * s, filter: "bandpass", hz: 1500 * bright, q: 1.2 }),
    // Grit pouring down.
    m.noise({
      at: 0.06,
      seconds: 0.35 + 0.6 * s,
      gain: 0.06 + 0.08 * s,
      filter: "highpass",
      hz: 2600,
      q: 0.5,
      envelope: "swell",
    }),
  ];
  // Debris trickle: little bits landing, thinning out.
  const span = 0.25 + 0.9 * long;
  const grains = 3 + Math.round(7 * s);
  for (let i = 0; i < grains; i += 1) {
    const at = 0.1 + m.between(0, span);
    v.push(
      m.noise({
        at,
        seconds: m.between(0.015, 0.05),
        gain: m.between(0.08, 0.22) * (1 - (0.5 * (at - 0.1)) / span),
        attack: 0.002,
        filter: "bandpass",
        hz: m.between(1800, 5500),
        q: 2.5,
      }),
    );
  }
  if (s > 0.6) v.push(m.tone({ at: m.between(0.3, 0.7), seconds: 0.08, gain: 0.25, hz: 160, toHz: 90 }));
  return v;
}

function otherCarVoices(m: VoiceMaker, { s, long, bright }: Scale): CrashVoice[] {
  const v: CrashVoice[] = [
    // The other car's panels booming, and its metal crunching.
    m.tone({ seconds: 0.25 + 0.3 * long, gain: 0.85, hz: 62, toHz: 44 }),
    m.tone({ seconds: 0.2 + 0.15 * long, gain: 0.25, wave: "triangle", hz: 150, toHz: 95, lowpassHz: 600 }),
    m.noise({
      seconds: 0.2 + 0.25 * s,
      gain: 0.5,
      filter: "bandpass",
      hz: 1100 * bright,
      toHz: 650 * bright,
      q: 2.5,
      envelope: "crunch",
    }),
  ];
  if (s > 0.25) {
    v.push(m.noise({ at: 0.01, seconds: 0.08 + 0.08 * s, gain: 0.25 * s, filter: "highpass", hz: 4500, q: 0.7 }));
    const tinkles = 3 + Math.round(7 * s);
    for (let i = 0; i < tinkles; i += 1) {
      v.push(
        m.tone({
          at: 0.02 + m.between(0, 0.35 * long),
          seconds: m.between(0.04, 0.14),
          gain: m.between(0.04, 0.1),
          attack: 0.001,
          hz: m.between(2800, 7500),
          detune: 0.01,
        }),
      );
    }
  }
  return v;
}

function treeVoices(m: VoiceMaker, { s, long, bright }: Scale, fall: number | null): CrashVoice[] {
  const v: CrashVoice[] = [
    // Woody thud and the resonant knock of the trunk.
    m.tone({ seconds: 0.12 + 0.15 * long, gain: 0.85, hz: 135, toHz: 58 }),
    m.noise({ seconds: 0.09, gain: 0.55, filter: "bandpass", hz: 480, toHz: 380, q: 5 }),
    // Leaves shaking.
    m.noise({
      at: 0.04,
      seconds: 0.35 + 0.5 * s,
      gain: 0.06 + 0.08 * s,
      filter: "highpass",
      hz: 3200,
      q: 0.5,
      envelope: "crunch",
    }),
  ];
  if (s > 0.35 || fall !== null) {
    // The trunk cracks and creaks (a slow, stick-slip sawtooth).
    v.push(m.noise({ at: 0.01, seconds: 0.035, gain: 0.35 + 0.3 * s, filter: "highpass", hz: 1400 * bright, q: 0.6 }));
    v.push(
      m.tone({
        at: 0.03,
        seconds: 0.25 + 0.25 * s,
        gain: 0.08 + 0.06 * s,
        wave: "sawtooth",
        hz: 92,
        toHz: 64,
        lowpassHz: 900,
        envelope: "crunch",
      }),
    );
  }
  if (fall !== null) {
    // Swish as it falls, a big rustle as the crown hits, then the ground thump and branches snapping.
    v.push(
      m.noise({
        at: 0.12,
        seconds: fall - 0.07,
        gain: 0.18,
        filter: "bandpass",
        hz: 1400,
        toHz: 350,
        q: 0.9,
        envelope: "swell",
      }),
    );
    v.push(
      m.noise({ at: fall - 0.05, seconds: 0.7, gain: 0.16, filter: "highpass", hz: 2800, q: 0.5, envelope: "crunch" }),
    );
    v.push(m.tone({ at: fall, seconds: 0.4, gain: 0.95, hz: 75, toHz: 32 }));
    v.push(m.noise({ at: fall, seconds: 0.35, gain: 0.6, filter: "lowpass", hz: 320, toHz: 120, q: 0.8 }));
    const snaps = 3 + Math.round(2 * m.r());
    for (let i = 0; i < snaps; i += 1) {
      v.push(
        m.noise({
          at: fall + m.between(0, 0.25),
          seconds: m.between(0.02, 0.04),
          gain: m.between(0.15, 0.3),
          attack: 0.001,
          filter: "highpass",
          hz: 1800,
          q: 0.7,
        }),
      );
    }
  }
  return v;
}

/** A hollow metal tube's inharmonic modes: [ratio, seconds, gain]. The high ones die first. */
const POLE_MODES: readonly (readonly [number, number, number])[] = [
  [1, 1.0, 0.42],
  [1.0045, 0.9, 0.18], // a close twin: the slow beat of a real post
  [2.76, 0.75, 0.3],
  [5.4, 0.5, 0.2],
  [8.93, 0.32, 0.12],
];

function poleVoices(m: VoiceMaker, { s, bright }: Scale, fall: number | null): CrashVoice[] {
  const base = m.between(380, 470);
  const ring = (at: number, pitch: number, length: number, level: number): CrashVoice[] =>
    POLE_MODES.map(([ratio, seconds, gain], i) => {
      const hz = base * pitch * ratio;
      return m.tone({
        at,
        seconds: seconds * length,
        gain: gain * level * (i >= 3 ? 0.5 + 0.5 * s : 1),
        attack: 0.002,
        hz,
        toHz: hz * 0.995,
        detune: 0.004,
      });
    });
  const v: CrashVoice[] = [
    m.noise({ seconds: 0.035, gain: 0.5, filter: "bandpass", hz: 2600 * bright, q: 2 }),
    m.tone({ seconds: 0.12, gain: 0.45, hz: 110, toHz: 50 }),
    ...ring(0, 1, 0.6 + 0.6 * s, 1),
  ];
  if (fall !== null) {
    // A whoosh as it topples, then a lower clang, a thump and a scrape along the road.
    v.push(
      m.noise({ at: 0.1, seconds: fall - 0.05, gain: 0.08, filter: "bandpass", hz: 900, toHz: 500, q: 1.2, envelope: "swell" }),
    );
    v.push(...ring(fall, 0.92, 0.6, 0.7));
    v.push(m.tone({ at: fall, seconds: 0.15, gain: 0.5, hz: 90, toHz: 40 }));
    v.push(
      m.noise({
        at: fall + 0.02,
        seconds: 0.3 + 0.2 * m.r(),
        gain: 0.3,
        filter: "bandpass",
        hz: 3200,
        toHz: 1900,
        q: 4,
        envelope: "crunch",
      }),
    );
  }
  return v;
}

function layer(source: CrashLayer["source"], startsAt: number, gain: number, pan: number, voices: CrashVoice[]): CrashLayer {
  const duration = Math.max(0, ...voices.map((v) => v.at + v.attack + v.seconds));
  return { source, startsAt, gain, pan: Math.min(1, Math.max(-1, pan)), voices, duration };
}

const OBJECT_LEVEL: Record<Obstacle, number> = { building: 0.8, car: 0.75, tree: 0.7, pole: 0.6 };
const PART_LEVEL: Record<CrashPart, number> = { front: 0.75, rear: 0.62, left: 0.7, right: 0.7 };
const ECHO: Record<Obstacle, number> = { building: 0.22, car: 0.18, tree: 0.1, pole: 0.15 };

/**
 * The full two-part crash. `strength` is 0 to 1 (min(1, impactSpeed / 15)). The car's bodywork
 * sounds first; the object answers `offset` seconds later. Pure: the same `random` sequence
 * gives the same plan.
 */
export function crashPlan(
  what: Obstacle,
  strength: number,
  opts: CrashOptions = {},
  random: () => number = Math.random,
): CrashPlan {
  const s = clamp01(Number.isFinite(strength) ? strength : 0);
  const part: CrashPart = opts.part ?? "front";
  const knockedDown = opts.knockedDown === true && (what === "tree" || what === "pole");
  const m = new VoiceMaker(random);
  const scale = scaleFor(s);

  // Harder hits answer a little sooner; always a clear gap.
  const offset = OFFSET_MIN + (OFFSET_MAX - OFFSET_MIN) * clamp01(0.55 * (1 - s) + 0.45 * m.r());
  const fall = knockedDown ? 0.4 + 0.4 * m.r() : null;

  const side = part === "left" ? -1 : part === "right" ? 1 : 0;
  const drift = (m.r() * 2 - 1) * 0.1;
  const car = layer("car", 0, PART_LEVEL[part] * scale.loud, side * 0.25 + drift, carVoices(m, part, scale));

  const objectVoices =
    what === "building"
      ? buildingVoices(m, scale)
      : what === "car"
        ? otherCarVoices(m, scale)
        : what === "tree"
          ? treeVoices(m, scale, fall)
          : poleVoices(m, scale, fall);
  const object = layer("object", offset, OBJECT_LEVEL[what] * scale.loud, side * 0.55 + drift, objectVoices);

  return {
    what,
    part,
    strength: s,
    knockedDown,
    car,
    object,
    offset,
    landingAt: fall === null ? null : offset + fall,
    wet: clamp01(ECHO[what] * (0.8 + 0.4 * m.r())),
    duration: Math.max(car.startsAt + car.duration, object.startsAt + object.duration),
  };
}

/**
 * How many of the oldest crashes still sounding must be cut so that a new one keeps the total
 * at `cap`. `endTimes` are the audio-clock end times of the crashes started so far, oldest first.
 */
export function crashesToCut(endTimes: readonly number[], now: number, cap: number = MAX_CRASHES): number {
  const alive = endTimes.filter((end) => end > now).length;
  return Math.max(0, alive + 1 - Math.max(1, cap));
}

// ------------------------------------------------------------------ playing a plan

const FLOOR = 0.0001;

/** Shape a gain over time for one voice. */
function applyEnvelope(param: AudioParam, start: number, v: CrashVoice, peak: number): void {
  const top = start + v.attack;
  const end = start + v.attack + v.seconds;
  const p = Math.max(FLOOR * 2, peak);
  param.setValueAtTime(FLOOR, start);
  if (v.envelope === "swell") {
    param.linearRampToValueAtTime(p, start + Math.max(v.attack, v.seconds * 0.45));
    param.exponentialRampToValueAtTime(FLOOR, end);
  } else if (v.envelope === "crunch") {
    // A stuttering fall: the loudness jumps about as it dies, like metal tearing.
    param.linearRampToValueAtTime(p, top);
    const n = v.flutter.length;
    for (let k = 1; k <= n; k += 1) {
      const fallOff = Math.pow(1 - k / n, 2);
      param.linearRampToValueAtTime(Math.max(FLOOR, p * fallOff * (v.flutter[k - 1] ?? 1)), top + (v.seconds * k) / n);
    }
  } else {
    param.exponentialRampToValueAtTime(p, top);
    param.exponentialRampToValueAtTime(FLOOR, end);
  }
}

interface ActiveCrash {
  readonly level: GainNode;
  /** Every source, with the time it is already set to stop. */
  readonly sources: { readonly node: AudioScheduledSourceNode; readonly stopAt: number }[];
  readonly endsAt: number;
}

/** When `source` ends, unplug it and every node after it. */
function unplugAfter(source: AudioScheduledSourceNode, nodes: readonly AudioNode[]): void {
  source.onended = () => {
    source.disconnect();
    for (const node of nodes) node.disconnect();
  };
}

/** Plays crash plans into `out`, with a shared short street echo. */
export class CrashSound {
  private readonly dry: GainNode;
  private readonly room: GainNode;
  private readonly noise: AudioBuffer;
  private active: ActiveCrash[] = [];

  constructor(
    private readonly context: AudioContext,
    out: AudioNode,
    level: number,
  ) {
    this.dry = context.createGain();
    this.dry.gain.value = level;
    this.dry.connect(out);

    // The echo off nearby walls: two short feedback delays, darkened each time round.
    this.room = context.createGain();
    for (const [delay, feedback] of [
      [0.043, 0.32],
      [0.067, 0.27],
    ] as const) {
      const line = context.createDelay(0.2);
      line.delayTime.value = delay;
      const dark = context.createBiquadFilter();
      dark.type = "lowpass";
      dark.frequency.value = 3000;
      const loop = context.createGain();
      loop.gain.value = feedback;
      this.room.connect(line);
      line.connect(dark);
      dark.connect(loop);
      loop.connect(line);
      dark.connect(this.dry);
    }

    // Two seconds of white noise, shared by every noise voice.
    const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;
  }

  play(plan: CrashPlan): void {
    const ctx = this.context;
    const now = ctx.currentTime;
    // Too many at once: fade out the oldest still sounding.
    const cut = crashesToCut(
      this.active.map((c) => c.endsAt),
      now,
    );
    this.active = this.active.filter((c) => c.endsAt > now);
    for (const old of this.active.splice(0, cut)) {
      old.level.gain.cancelScheduledValues(now);
      old.level.gain.setTargetAtTime(0, now, 0.015);
      const cutAt = now + 0.08;
      for (const { node, stopAt } of old.sources) {
        // Only bring a stop forward: the last stop() wins, so a later one would extend it.
        if (stopAt <= cutAt) continue;
        try {
          node.stop(cutAt);
        } catch {
          // Already stopped.
        }
      }
    }

    const t = now + 0.005;
    const endsAt = t + plan.duration + 0.05;
    const level = ctx.createGain();
    level.connect(this.dry);
    const send = ctx.createGain();
    send.gain.value = plan.wet;
    level.connect(send);
    send.connect(this.room);
    const sources: ActiveCrash["sources"] = [];
    const shared: AudioNode[] = [level, send];

    for (const part of [plan.car, plan.object]) {
      const out = ctx.createGain();
      out.gain.value = part.gain;
      if (typeof ctx.createStereoPanner === "function") {
        const pan = ctx.createStereoPanner();
        pan.pan.value = part.pan;
        out.connect(pan);
        pan.connect(level);
        shared.push(pan);
      } else {
        out.connect(level);
      }
      shared.push(out);
      for (const voice of part.voices) sources.push(this.voice(voice, t + part.startsAt + voice.at, out));
    }

    // A silent source that unplugs the crash's shared nodes once everything has died away.
    const done = ctx.createConstantSource();
    done.offset.value = 0;
    done.connect(level);
    unplugAfter(done, shared);
    done.start(t);
    done.stop(endsAt + 0.05);
    sources.push({ node: done, stopAt: endsAt + 0.05 });

    this.active.push({ level, sources, endsAt });
  }

  private voice(v: CrashVoice, start: number, out: AudioNode): ActiveCrash["sources"][number] {
    const ctx = this.context;
    const nyquist = ctx.sampleRate * 0.45;
    const end = start + v.attack + v.seconds;
    const gain = ctx.createGain();
    applyEnvelope(gain.gain, start, v, v.gain);
    gain.connect(out);

    if (v.kind === "noise") {
      const source = ctx.createBufferSource();
      source.buffer = this.noise;
      const filter = ctx.createBiquadFilter();
      filter.type = v.filter;
      filter.Q.value = v.q;
      filter.frequency.setValueAtTime(Math.min(nyquist, Math.max(20, v.hz)), start);
      if (v.toHz !== v.hz) filter.frequency.exponentialRampToValueAtTime(Math.min(nyquist, Math.max(20, v.toHz)), end);
      source.connect(filter);
      filter.connect(gain);
      unplugAfter(source, [filter, gain]);
      const length = v.attack + v.seconds + 0.02;
      source.start(start, Math.max(0, Math.random() * (this.noise.duration - length - 0.05)));
      source.stop(end + 0.02);
      return { node: source, stopAt: end + 0.02 };
    }

    const osc = ctx.createOscillator();
    osc.type = v.wave;
    osc.frequency.setValueAtTime(Math.max(1, v.hz), start);
    if (v.toHz !== v.hz) osc.frequency.exponentialRampToValueAtTime(Math.max(1, v.toHz), end);
    const chain: AudioNode[] = [gain];
    if (v.lowpassHz !== null) {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = Math.min(nyquist, v.lowpassHz);
      osc.connect(lp);
      lp.connect(gain);
      chain.push(lp);
    } else {
      osc.connect(gain);
    }
    unplugAfter(osc, chain);
    osc.start(start);
    osc.stop(end + 0.02);
    return { node: osc, stopAt: end + 0.02 };
  }
}
