/**
 * The sound of the tyres rolling, made with Web Audio from filtered noise (no sound files):
 * - asphalt: road roar (low-passed noise) that gets louder and brighter with speed, a hiss
 *   on top at speed, and a faint hum from the tread pattern;
 * - sidewalk (paving): the same roar a little harsher, a gritty concrete band, and the
 *   tick of the slab joints going under the wheels;
 * - grass: no road hiss, but a soft swish and rustle, a low rumble from the uneven ground,
 *   and random clumps hitting the tyres.
 * Grounds crossfade smoothly. `curbBump` plays the thump of a wheel going over a kerb.
 * The tyre screech of a slide stays in `CarAudio`.
 *
 * It uses the shared audio context from `CarAudio`, so `resumeAudio()` from the Start click
 * lets it play. Without Web Audio (tests) it does nothing.
 */

import { audioContext } from "../vehicle/CarAudio";
import type { Ground } from "../world/Ground";

/** What the tyres sound like at a moment. Pure, so it can be tested without audio. All levels 0 to 1. */
export interface TyreVoice {
  /** Road roar (low-passed noise) and its cut-off: rises with speed. */
  readonly roar: number;
  readonly roarHz: number;
  /** High hiss of rubber on a hard surface, and the high-pass it goes through. */
  readonly hiss: number;
  readonly hissHz: number;
  /** Tread-pattern hum and its pitch (tread blocks passing per second). */
  readonly hum: number;
  readonly humHz: number;
  /** Harsh gritty band of tyres on concrete paving. */
  readonly concrete: number;
  /** Slab joints per second going under the wheels (paving only). */
  readonly joints: number;
  /** Soft swish and rustle of grass, and the band-pass it goes through. */
  readonly swish: number;
  readonly swishHz: number;
  /** Low rumble of uneven ground. */
  readonly rumble: number;
  /** Clumps of turf hitting the tyres, on average per second (grass only). */
  readonly clumps: number;
}

/** Spacing of the tread blocks round the tyre, in metres. */
export const TREAD_PITCH = 0.035;
/** Length of a paving slab: one joint per this many metres. */
export const SLAB_LENGTH = 1.5;
/** Speed at which the roar is at full loudness and brightness, m/s. */
const FULL_SPEED = 30;

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/**
 * The tyre sound for the car's forward `speed` and sideways `slide` (m/s) on `ground`.
 * Silent when the car is still. Sliding on grass swishes and rumbles louder.
 */
export function tyreVoice(speed: number, ground: Ground, slide: number): TyreVoice {
  const s = Math.hypot(speed, slide);
  const k = clamp01(s / FULL_SPEED);
  // Fades in over the first couple of m/s, so a car creeping along makes almost no sound.
  const fade = clamp01((s - 0.2) / 2);
  const level = fade * (0.15 + 0.85 * Math.pow(k, 0.8));
  const slip = clamp01(Math.abs(slide) / 6);
  const humHz = Math.abs(speed) / TREAD_PITCH;

  if (ground === "grass") {
    return {
      roar: 0,
      roarHz: 200,
      hiss: 0,
      hissHz: 4000,
      hum: 0,
      humHz,
      concrete: 0,
      joints: 0,
      swish: clamp01(level * 0.85 * (1 + 0.8 * slip)),
      swishHz: 700 + 1500 * k,
      rumble: clamp01(level * 0.7 + 0.3 * slip * fade),
      clumps: fade * (1 + 6 * k + 4 * slip),
    };
  }
  const paving = ground === "sidewalk";
  return {
    roar: clamp01(level * (paving ? 0.9 : 1) + 0.25 * slip * fade),
    roarHz: (300 + 1500 * k) * (paving ? 1.3 : 1),
    hiss: clamp01(level * k * (paving ? 0.8 : 0.6)),
    hissHz: 2500 + 3000 * k,
    hum: clamp01(level * (paving ? 0.5 : 0.35) * (1 - 0.5 * k)),
    humHz,
    concrete: paving ? clamp01(level * 0.6) : 0,
    joints: paving ? (fade * Math.abs(speed)) / SLAB_LENGTH : 0,
    swish: 0,
    swishHz: 700 + 1500 * k,
    rumble: clamp01(level * (paving ? 0.25 : 0.1)),
    clumps: 0,
  };
}

/** What the tyre sound follows each frame. */
export interface TyreSoundInput {
  /** Forward speed, m/s (negative in reverse). */
  readonly speed: number;
  readonly ground: Ground;
  /** Sideways slide speed, m/s. */
  readonly slide: number;
  /** False while the game is paused: the tyres go quiet. Missing means running. */
  readonly running?: boolean;
}

/** Master loudness of the tyre sounds (the engine is 0.16, the screech 0.09). */
export const TYRE_LEVEL = 0.11;
/** Time constant of every level and tone change, seconds: grounds crossfade over about a third of a second. */
const FADE = 0.1;

interface Graph {
  readonly context: AudioContext;
  readonly master: GainNode;
  readonly noise: AudioBuffer;
  readonly roarFilter: BiquadFilterNode;
  readonly roarFilter2: BiquadFilterNode;
  readonly roar: GainNode;
  readonly hissFilter: BiquadFilterNode;
  readonly hiss: GainNode;
  readonly humOsc: OscillatorNode;
  readonly hum: GainNode;
  readonly wobble: OscillatorNode;
  readonly concrete: GainNode;
  readonly swishFilter: BiquadFilterNode;
  readonly swish: GainNode;
  readonly rumble: GainNode;
  /** One-shot bursts (clumps, joints, kerbs) go here. */
  readonly bursts: GainNode;
}

export class TyreSound {
  private graph: Graph | null = null;
  private lastTime = -1;
  private jointPhase = 0;

  /** Follow the car. Call once per frame. Builds the sound the first time Web Audio is allowed. */
  update(input: TyreSoundInput): void {
    const g = this.graph ?? this.build();
    if (!g) return;
    const t = g.context.currentTime;
    const dt = this.lastTime < 0 ? 0 : Math.min(0.1, Math.max(0, t - this.lastTime));
    this.lastTime = t;
    const running = input.running ?? true;
    const v = tyreVoice(input.speed, input.ground, input.slide);

    g.master.gain.setTargetAtTime(running ? TYRE_LEVEL : 0, t, 0.08);
    g.roar.gain.setTargetAtTime(v.roar, t, FADE);
    g.roarFilter.frequency.setTargetAtTime(v.roarHz, t, FADE);
    g.roarFilter2.frequency.setTargetAtTime(v.roarHz * 1.6, t, FADE);
    g.hiss.gain.setTargetAtTime(v.hiss * 0.5, t, FADE);
    g.hissFilter.frequency.setTargetAtTime(v.hissHz, t, FADE);
    g.hum.gain.setTargetAtTime(v.hum * 0.12, t, FADE);
    g.humOsc.frequency.setTargetAtTime(Math.max(20, v.humHz), t, FADE);
    // The hum wavers once per wheel turn (wheel about 1.9 m round).
    g.wobble.frequency.setTargetAtTime(Math.max(0.1, Math.abs(input.speed) / 1.9), t, FADE);
    g.concrete.gain.setTargetAtTime(v.concrete * 0.5, t, FADE);
    g.swish.gain.setTargetAtTime(v.swish, t, FADE);
    g.swishFilter.frequency.setTargetAtTime(v.swishHz, t, FADE);
    g.rumble.gain.setTargetAtTime(v.rumble, t, FADE);

    if (!running || dt === 0) return;
    // Clumps of turf: at random, on average `clumps` per second.
    if (v.clumps > 0 && Math.random() < v.clumps * dt) {
      const seconds = 0.06 + Math.random() * 0.08;
      this.burst(g, { hz: 250 + Math.random() * 350, q: 1.2, seconds, gain: 0.15 + Math.random() * 0.25 });
    }
    // Paving joints: regular ticks, a tick per slab per axle pair (folded into one).
    this.jointPhase += v.joints * dt;
    if (this.jointPhase >= 1) {
      this.jointPhase %= 1;
      this.burst(g, { hz: 900, q: 0.9, seconds: 0.03, gain: 0.18 });
      this.burst(g, { hz: 120, q: 0.7, seconds: 0.05, gain: 0.25 });
    }
  }

  /** A wheel going over a kerb: a low thump and a short knock. `strength` is 0 to 1 (see `kerbBump`). */
  curbBump(strength: number): void {
    const g = this.graph ?? this.build();
    if (!g || !(strength > 0)) return;
    const k = Math.min(1, strength);
    const context = g.context;
    const t = context.currentTime + 0.005;
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.frequency.setValueAtTime(85, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.16);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.9 * k, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    osc.connect(gain);
    gain.connect(g.bursts);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(t);
    osc.stop(t + 0.22);
    this.burst(g, { hz: 380, q: 0.8, seconds: 0.09, gain: 0.6 * k });
    // The rear wheels follow a moment later.
    const later = context.currentTime + 0.12;
    this.burst(g, { hz: 320, q: 0.8, seconds: 0.08, gain: 0.4 * k }, later);
  }

  /** One short burst of band-passed noise into the bursts bus, unplugged when it ends. */
  private burst(g: Graph, b: { hz: number; q: number; seconds: number; gain: number }, at?: number): void {
    const context = g.context;
    const t = (at ?? context.currentTime) + 0.005;
    const source = context.createBufferSource();
    source.buffer = g.noise;
    const filter = context.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = b.hz;
    filter.Q.value = b.q;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, b.gain), t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + b.seconds);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(g.bursts);
    source.onended = () => {
      source.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    source.start(t, Math.random() * (g.noise.duration - b.seconds - 0.05));
    source.stop(t + b.seconds + 0.02);
  }

  private build(): Graph | null {
    const context = audioContext();
    if (!context) return null;

    const master = context.createGain();
    master.gain.value = 0;
    master.connect(context.destination);

    const noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    // Each layer plays the same noise from a different point, so the layers do not sound alike.
    const loop = (): AudioBufferSourceNode => {
      const source = context.createBufferSource();
      source.buffer = noise;
      source.loop = true;
      source.start(0, Math.random() * noise.duration);
      return source;
    };
    const filter = (type: BiquadFilterType, hz: number, q: number): BiquadFilterNode => {
      const f = context.createBiquadFilter();
      f.type = type;
      f.frequency.value = hz;
      f.Q.value = q;
      return f;
    };
    const silent = (): GainNode => {
      const gain = context.createGain();
      gain.gain.value = 0;
      gain.connect(master);
      return gain;
    };

    // Road roar: noise through two low-passes (a dull, deep rush), brighter as the cut-off rises.
    const roarFilter = filter("lowpass", 300, 0.7);
    const roarFilter2 = filter("lowpass", 480, 0.5);
    const roar = silent();
    loop().connect(roarFilter);
    roarFilter.connect(roarFilter2);
    roarFilter2.connect(roar);

    // Hiss: the top of the noise.
    const hissFilter = filter("highpass", 2500, 0.5);
    const hiss = silent();
    loop().connect(hissFilter);
    hissFilter.connect(hiss);

    // Tread hum: a soft triangle at the tread-block rate, wavering once per wheel turn.
    const humOsc = context.createOscillator();
    humOsc.type = "triangle";
    const humBand = filter("lowpass", 900, 0.7);
    const hum = silent();
    const humWaver = context.createGain();
    humWaver.gain.value = 0.7;
    const wobble = context.createOscillator();
    const wobbleDepth = context.createGain();
    wobbleDepth.gain.value = 0.3;
    wobble.connect(wobbleDepth);
    wobbleDepth.connect(humWaver.gain);
    humOsc.connect(humBand);
    humBand.connect(humWaver);
    humWaver.connect(hum);
    humOsc.start();
    wobble.start();

    // Concrete: a gritty mid band.
    const concreteBand = filter("bandpass", 1400, 1.2);
    const concrete = silent();
    loop().connect(concreteBand);
    concreteBand.connect(concrete);

    // Grass swish: a soft band of noise whose loudness flutters (two slow wobbles), like a rustle.
    const swishFilter = filter("bandpass", 900, 0.8);
    const swishFlutter = context.createGain();
    swishFlutter.gain.value = 0.6;
    for (const [hz, depth] of [
      [5.3, 0.25],
      [8.9, 0.15],
    ] as const) {
      const lfo = context.createOscillator();
      lfo.frequency.value = hz;
      const lfoDepth = context.createGain();
      lfoDepth.gain.value = depth;
      lfo.connect(lfoDepth);
      lfoDepth.connect(swishFlutter.gain);
      lfo.start();
    }
    const swish = silent();
    loop().connect(swishFilter);
    swishFilter.connect(swishFlutter);
    swishFlutter.connect(swish);

    // Rumble: the bottom of the noise.
    const rumbleFilter = filter("lowpass", 130, 0.9);
    const rumble = silent();
    loop().connect(rumbleFilter);
    rumbleFilter.connect(rumble);

    const bursts = context.createGain();
    // Louder than the rolling layers: a kerb or a clump is a sharp event.
    bursts.gain.value = 1.8;
    bursts.connect(master);

    this.graph = {
      context,
      master,
      noise,
      roarFilter,
      roarFilter2,
      roar,
      hissFilter,
      hiss,
      humOsc,
      hum,
      wobble,
      concrete,
      swishFilter,
      swish,
      rumble,
      bursts,
    };
    return this.graph;
  }
}
