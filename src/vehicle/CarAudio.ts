/**
 * The car's sounds, all made with the browser's Web Audio (no sound files):
 * - engine: an old 1980s four-cylinder. In first gear (and reverse) the straight-cut gears
 *   whine; in the first two gears the engine growls; from third gear up it gets calmer.
 * - tyres: a screech while the car slides (handbrake skid).
 * - indicator: the tick-tock of the flasher relay.
 * - damage: a crashed engine runs rough, quieter and slightly out of tune, and misfires.
 * - crashes: a thump and crunching metal (building, car), a wooden thud (tree) or a ringing
 *   clang (lamp post), louder and longer for harder hits.
 *
 * Browsers only allow sound after the player clicks or presses a key on the page; call
 * `resumeAudio()` from that click (the Start button does).
 */

import type { Obstacle } from "../physics/AccidentImpact";

let shared: AudioContext | null = null;

/** The one audio context the game uses, made the first time it is needed. Null without Web Audio. */
export function audioContext(): AudioContext | null {
  if (shared) return shared;
  const AudioCtor = typeof window !== "undefined" ? window.AudioContext : undefined;
  if (!AudioCtor) return null;
  shared = new AudioCtor();
  return shared;
}

/** Let sound play. Call from a click or key press. */
export function resumeAudio(): void {
  const context = audioContext();
  if (context && context.state === "suspended") void context.resume();
}

// ------------------------------------------------------------------ engine voice (pure)

export interface EngineState {
  /** Rev counter reading, 0 to 1 (1 is 8000 rpm). */
  readonly rpmFraction: number;
  /** "N", "R" or "1" to "5". */
  readonly gear: string;
  /** Accelerator, 0 to 1. */
  readonly throttle: number;
  /** Engine damage from crashes, 0 (new) to 1 (wrecked). Missing means no damage. */
  readonly damage?: number;
}

/** What the engine sounds like at a moment. Pure, so it can be tested without audio. */
export interface EngineVoice {
  readonly rpm: number;
  /** Firing frequency of a four-cylinder four-stroke: two firings per turn of the crank. */
  readonly firingHz: number;
  /** How rough and loud the growl is, 0 to 1. */
  readonly growl: number;
  /** Loudness of the gearbox whine, 0 to 1, and its pitch. */
  readonly whine: number;
  readonly whineHz: number;
  /** Tone: the low-pass filter's cut-off in hertz (lower is mellower). */
  readonly cutoffHz: number;
  /** Overall loudness, 0 to 1. */
  readonly volume: number;
  /** How sick the engine sounds, 0 (healthy) to 1 (wrecked). Equals the damage. */
  readonly roughness: number;
  /** Depth of the loudness wobble (uneven firing); deeper on a damaged engine. */
  readonly burbleDepth: number;
  /** How far the second sawtooth is pitched off the first (0.012 is 1.2 %); more when damaged. */
  readonly detune: number;
  /** Average misfires per second: a sudden dip in loudness. Zero until the damage passes half. */
  readonly misfireRate: number;
}

const IDLE_RPM = 850;

/** Growl by gear: strong in first and second, calmer from third. */
const GROWL_BY_GEAR: Record<string, number> = { N: 0.35, R: 0.8, "1": 1, "2": 0.85, "3": 0.5, "4": 0.38, "5": 0.3 };

/** Straight-cut first and reverse gears whine; the others are helical and quiet. */
const WHINE_BY_GEAR: Record<string, number> = { R: 1, "1": 1, "2": 0.15 };

export function engineVoice(state: EngineState): EngineVoice {
  const throttle = Math.min(1, Math.max(0, state.throttle));
  const rpm = Math.max(IDLE_RPM, Math.min(1, Math.max(0, state.rpmFraction)) * 8000);
  const firingHz = (rpm / 60) * 2;
  const calm = Number(state.gear) >= 3;
  const growl = (GROWL_BY_GEAR[state.gear] ?? 0.5) * (0.55 + 0.45 * throttle);
  // The whine rises with road speed in the gear (here: with revs) and is loudest on the throttle.
  const whine = (WHINE_BY_GEAR[state.gear] ?? 0) * (0.35 + 0.65 * throttle) * Math.min(1, (rpm - IDLE_RPM) / 1500);
  const whineHz = (rpm / 60) * 9;
  const cutoffHz = (380 + rpm * 0.22 + throttle * 700) * (calm ? 0.7 : 1);
  // A damaged engine runs rough: deeper wobble, a little out of tune, quieter, and it misfires.
  const damage = Math.min(1, Math.max(0, state.damage ?? 0));
  const volume = (0.5 + 0.35 * throttle + 0.15 * growl) * (calm ? 0.75 : 1) * (1 - 0.25 * damage);
  return {
    rpm,
    firingHz,
    growl,
    whine: Math.max(0, whine),
    whineHz,
    cutoffHz,
    volume: Math.min(1, volume),
    roughness: damage,
    burbleDepth: 0.25 * growl + 0.5 * damage,
    detune: 0.012 + 0.03 * damage,
    misfireRate: damage > 0.5 ? (damage - 0.5) * 6 : 0,
  };
}

// ------------------------------------------------------------------ crash sounds (pure recipe)

/** A falling sine: the body thump of an impact. */
export interface ThumpLayer {
  readonly fromHz: number;
  readonly toHz: number;
  readonly seconds: number;
  readonly gain: number;
}

/** A burst of filtered noise. `startsAt` lists when each overlapping burst begins (seconds). */
export interface NoiseLayer {
  readonly filter: "bandpass" | "lowpass" | "highpass";
  readonly hz: number;
  readonly q: number;
  readonly seconds: number;
  readonly gain: number;
  readonly startsAt: readonly number[];
  /** True for a stuttering, jagged decay (crunching metal); false for a smooth one. */
  readonly jagged: boolean;
}

/** One ringing tone of a struck metal pole. */
export interface ClangPartial {
  readonly hz: number;
  readonly seconds: number;
  readonly gain: number;
}

/** Everything needed to play one crash. Pure numbers, so it can be tested without audio. */
export interface CrashRecipe {
  /** Overall loudness of the crash, 0 to 1. */
  readonly volume: number;
  /** When the last layer has died away, in seconds. */
  readonly duration: number;
  readonly thump: ThumpLayer;
  /** Crunching metal (building or car). */
  readonly crunch: NoiseLayer | null;
  /** Glass and loose metal settling after a hard crash. */
  readonly rattle: NoiseLayer | null;
  /** The dull woody knock of a tree. */
  readonly knock: NoiseLayer | null;
  /** The snap of a tree trunk breaking (strong hits only). */
  readonly crack: NoiseLayer | null;
  /** Leaves shaking after a strong tree hit. */
  readonly rustle: NoiseLayer | null;
  /** The ringing clang of a metal pole. */
  readonly partials: readonly ClangPartial[];
}

/** The ring of a lamp post: inharmonic tones, the high ones dying first. */
const POLE_PARTIALS: readonly (readonly [hz: number, seconds: number, gain: number])[] = [
  [420, 0.9, 0.5],
  [1130, 0.65, 0.35],
  [2210, 0.42, 0.24],
  [3350, 0.28, 0.15],
];

/**
 * How a crash into `what` sounds at `strength` (0 to 1; the caller passes
 * min(1, impactSpeed / 15)). Stronger hits are louder and last longer.
 */
export function crashRecipe(what: Obstacle, strength: number): CrashRecipe {
  const s = Math.min(1, Math.max(0, Number.isFinite(strength) ? strength : 0));
  const loud = 0.25 + 0.75 * s;
  const long = 0.5 + 0.5 * s;
  const none = { crunch: null, rattle: null, knock: null, crack: null, rustle: null, partials: [] };

  let recipe: Omit<CrashRecipe, "duration">;
  if (what === "building" || what === "car") {
    const bursts = 1 + Math.round(2 * s);
    recipe = {
      ...none,
      volume: (what === "building" ? 1 : 0.9) * loud,
      thump: { fromHz: 90, toHz: 35, seconds: 0.3 * long + 0.05, gain: 0.9 },
      crunch: {
        filter: "bandpass",
        hz: what === "building" ? 2200 : 1700,
        q: 1.3,
        seconds: 0.4 + 0.3 * s,
        gain: 0.6,
        startsAt: [0, 0.07, 0.16].slice(0, bursts),
        jagged: true,
      },
      rattle: {
        filter: "highpass",
        hz: 4500,
        q: 0.7,
        seconds: 0.4 + 0.6 * s,
        gain: 0.12,
        startsAt: [0.05],
        jagged: true,
      },
    };
  } else if (what === "tree") {
    recipe = {
      ...none,
      volume: 0.75 * loud,
      thump: { fromHz: 120, toHz: 55, seconds: 0.18 * long + 0.04, gain: 0.85 },
      knock: { filter: "lowpass", hz: 600, q: 1, seconds: 0.08, gain: 0.5, startsAt: [0], jagged: false },
      crack:
        s > 0.5
          ? { filter: "highpass", hz: 1200, q: 0.5, seconds: 0.035, gain: 0.45, startsAt: [0.02], jagged: false }
          : null,
      rustle:
        s > 0.4
          ? { filter: "highpass", hz: 3000, q: 0.5, seconds: 0.5, gain: 0.1, startsAt: [0.04], jagged: true }
          : null,
    };
  } else {
    recipe = {
      ...none,
      volume: 0.6 * loud,
      thump: { fromHz: 100, toHz: 45, seconds: 0.12, gain: 0.5 },
      partials: POLE_PARTIALS.map(([hz, seconds, gain]) => ({ hz, seconds: seconds * long, gain })),
    };
  }

  const ends = [recipe.thump.seconds, ...recipe.partials.map((p) => p.seconds)];
  for (const layer of [recipe.crunch, recipe.rattle, recipe.knock, recipe.crack, recipe.rustle]) {
    if (layer) ends.push(Math.max(...layer.startsAt) + layer.seconds);
  }
  return { ...recipe, duration: Math.max(...ends) };
}

let noiseBuffer: AudioBuffer | null = null;

/** Two seconds of white noise, made once and shared by every crash. */
function whiteNoise(context: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === context.sampleRate) return noiseBuffer;
  const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  noiseBuffer = buffer;
  return buffer;
}

/** Stop-and-tidy: when `source` ends, unplug it and every node after it. */
function cleanUpAfter(source: AudioScheduledSourceNode, nodes: readonly AudioNode[]): void {
  source.onended = () => {
    source.disconnect();
    for (const node of nodes) node.disconnect();
  };
}

/** Play one crash recipe into `out`, starting now. Every node is one-shot and unplugged afterwards. */
function playCrash(context: AudioContext, out: AudioNode, recipe: CrashRecipe): void {
  const t = context.currentTime + 0.005;
  const level = context.createGain();
  level.gain.value = recipe.volume;
  level.connect(out);
  // Unplug the crash's own level control once everything has died away.
  const done = context.createConstantSource();
  done.connect(level);
  done.offset.value = 0;
  cleanUpAfter(done, [level]);
  done.start(t);
  done.stop(t + recipe.duration + 0.1);

  // Thump: a sine sweeping down.
  const { thump } = recipe;
  const osc = context.createOscillator();
  const oscGain = context.createGain();
  osc.frequency.setValueAtTime(thump.fromHz, t);
  osc.frequency.exponentialRampToValueAtTime(thump.toHz, t + thump.seconds);
  oscGain.gain.setValueAtTime(0.0001, t);
  oscGain.gain.exponentialRampToValueAtTime(thump.gain, t + 0.006);
  oscGain.gain.exponentialRampToValueAtTime(0.0001, t + thump.seconds);
  osc.connect(oscGain);
  oscGain.connect(level);
  cleanUpAfter(osc, [oscGain]);
  osc.start(t);
  osc.stop(t + thump.seconds + 0.02);

  // Ringing partials of a metal pole.
  for (const p of recipe.partials) {
    const tone = context.createOscillator();
    const toneGain = context.createGain();
    tone.frequency.value = p.hz * (1 + (Math.random() - 0.5) * 0.01);
    toneGain.gain.setValueAtTime(0.0001, t);
    toneGain.gain.exponentialRampToValueAtTime(p.gain, t + 0.003);
    toneGain.gain.exponentialRampToValueAtTime(0.0001, t + p.seconds);
    tone.connect(toneGain);
    toneGain.connect(level);
    cleanUpAfter(tone, [toneGain]);
    tone.start(t);
    tone.stop(t + p.seconds + 0.02);
  }

  // Noise layers: crunch, rattle, knock, crack, rustle.
  const buffer = whiteNoise(context);
  for (const layer of [recipe.crunch, recipe.rattle, recipe.knock, recipe.crack, recipe.rustle]) {
    if (!layer) continue;
    for (const [i, offset] of layer.startsAt.entries()) {
      const start = t + offset;
      // Later bursts are a little quieter and shorter.
      const seconds = layer.seconds * (1 - 0.2 * i);
      const peak = layer.gain * (1 - 0.25 * i);
      const source = context.createBufferSource();
      source.buffer = buffer;
      const filter = context.createBiquadFilter();
      filter.type = layer.filter;
      filter.frequency.value = layer.hz * (1 + (Math.random() - 0.5) * 0.3);
      filter.Q.value = layer.q;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.004);
      if (layer.jagged) {
        // A stuttering decay: the loudness jumps about as it falls, like metal tearing.
        const steps = Math.max(4, Math.round(seconds / 0.025));
        for (let k = 1; k <= steps; k += 1) {
          const at = start + 0.004 + (seconds * k) / steps;
          const fall = Math.pow(1 - k / steps, 2);
          gain.gain.linearRampToValueAtTime(Math.max(0.0001, peak * fall * (0.3 + 0.7 * Math.random())), at);
        }
      } else {
        gain.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
      }
      source.connect(filter);
      filter.connect(gain);
      gain.connect(level);
      cleanUpAfter(source, [filter, gain]);
      source.start(start, Math.max(0, Math.random() * (buffer.duration - seconds - 0.05)));
      source.stop(start + seconds + 0.02);
    }
  }
}

/** Tyre screech loudness, 0 to 1, from the sideways slide speed (m/s). */
export function screechFor(slide: number): number {
  return Math.min(1, Math.max(0, (Math.abs(slide) - 1.2) / 6));
}

// ------------------------------------------------------------------ audio graph

/** A soft-clipping curve: more `drive` gives a rougher, growlier sound. */
function growlCurve(drive: number): Float32Array {
  const n = 512;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
  }
  return curve;
}

export interface CarSoundInput extends EngineState {
  /** False while the game is paused: everything goes quiet. */
  readonly running: boolean;
  /** Sideways slide speed in m/s. */
  readonly slide: number;
}

/** Master loudness of the engine and tyres, so the horn still stands out. */
const ENGINE_LEVEL = 0.16;
const SCREECH_LEVEL = 0.09;
/** Loudness of crash sounds: a crash should be the loudest thing in the game. */
const CRASH_LEVEL = 0.5;

export class CarAudio {
  private graph: {
    context: AudioContext;
    master: GainNode;
    oscillators: OscillatorNode[];
    sub: OscillatorNode;
    burble: OscillatorNode;
    drive: GainNode;
    shaper: WaveShaperNode;
    filter: BiquadFilterNode;
    engine: GainNode;
    burbleDepth: GainNode;
    whine: OscillatorNode;
    whineGain: GainNode;
    screech: GainNode;
    misfire: GainNode;
  } | null = null;
  private lastGrowl = -1;
  private lastTime = -1;
  /** Crash sounds go straight to the speakers, not through the engine's master (silent when paused). */
  private crashBus: GainNode | null = null;

  /** Follow the car. Call once per frame. Builds the sound the first time Web Audio is allowed. */
  update(input: CarSoundInput): void {
    const g = this.graph ?? this.build();
    if (!g) return;
    const t = g.context.currentTime;
    const smooth = 0.05;
    const v = engineVoice(input);

    g.master.gain.setTargetAtTime(input.running ? 1 : 0, t, 0.08);
    for (const [i, osc] of g.oscillators.entries()) {
      // Two slightly different pitches beat against each other: the rough idle of an old engine.
      // A damaged engine drifts further out of tune.
      osc.frequency.setTargetAtTime(v.firingHz * (i === 0 ? 1 : 1 + v.detune), t, smooth);
    }
    g.sub.frequency.setTargetAtTime(v.firingHz / 2, t, smooth);
    // Uneven firing: the loudness wobbles once per crank turn, deeper when damaged.
    g.burble.frequency.setTargetAtTime(v.rpm / 60, t, smooth);
    g.burbleDepth.gain.setTargetAtTime(v.burbleDepth, t, smooth);
    // Misfire: now and then a badly damaged engine drops out for a moment.
    const dt = this.lastTime < 0 ? 0 : Math.min(0.1, t - this.lastTime);
    this.lastTime = t;
    if (v.misfireRate > 0 && Math.random() < v.misfireRate * dt) {
      g.misfire.gain.cancelScheduledValues(t);
      g.misfire.gain.setValueAtTime(0.15, t);
      g.misfire.gain.setTargetAtTime(1, t + 0.04, 0.03);
    }
    g.drive.gain.setTargetAtTime(1 + v.growl * 2.5, t, smooth);
    // Rebuilding the clipping curve is costly; only do it when the growl changes noticeably.
    if (Math.abs(v.growl - this.lastGrowl) > 0.08) {
      g.shaper.curve = growlCurve(1 + v.growl * 4) as Float32Array<ArrayBuffer>;
      this.lastGrowl = v.growl;
    }
    g.filter.frequency.setTargetAtTime(v.cutoffHz, t, smooth);
    g.engine.gain.setTargetAtTime(ENGINE_LEVEL * v.volume, t, smooth);
    g.whine.frequency.setTargetAtTime(v.whineHz, t, smooth);
    g.whineGain.gain.setTargetAtTime(0.05 * v.whine, t, smooth);
    g.screech.gain.setTargetAtTime(input.running ? SCREECH_LEVEL * screechFor(input.slide) : 0, t, 0.04);
  }

  /** One click of the indicator relay; `on` is the tick (lamp on), otherwise the tock. */
  tick(on: boolean): void {
    const g = this.graph;
    if (!g) return;
    const t = g.context.currentTime;
    const osc = g.context.createOscillator();
    const gain = g.context.createGain();
    osc.type = "square";
    osc.frequency.value = on ? 1900 : 1400;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.06, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.025);
    osc.connect(gain);
    gain.connect(g.context.destination);
    osc.start(t);
    osc.stop(t + 0.03);
  }

  /**
   * The sound of hitting `what`. `strength` is 0 to 1: pass min(1, impactSpeed / 15).
   * Plays even when the engine is off or wrecked. Does nothing without Web Audio.
   */
  crash(what: Obstacle, strength: number): void {
    const context = audioContext();
    if (!context) return;
    if (!this.crashBus) {
      this.crashBus = context.createGain();
      this.crashBus.gain.value = CRASH_LEVEL;
      this.crashBus.connect(context.destination);
    }
    playCrash(context, this.crashBus, crashRecipe(what, strength));
  }

  private build(): CarAudio["graph"] {
    const context = audioContext();
    if (!context) return null;

    const master = context.createGain();
    master.gain.value = 0;
    master.connect(context.destination);

    // Engine: two sawtooths at the firing frequency, a square an octave down for body,
    // through a growl (soft clipping) and a low-pass filter for the muffled exhaust note.
    const drive = context.createGain();
    const oscillators = [0, 1].map(() => {
      const osc = context.createOscillator();
      osc.type = "sawtooth";
      osc.connect(drive);
      return osc;
    });
    const sub = context.createOscillator();
    sub.type = "square";
    const subGain = context.createGain();
    subGain.gain.value = 0.6;
    sub.connect(subGain);
    subGain.connect(drive);

    const shaper = context.createWaveShaper();
    shaper.curve = growlCurve(2) as Float32Array<ArrayBuffer>;
    shaper.oversample = "2x";
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = 1.4;
    const engine = context.createGain();
    engine.gain.value = 0;
    drive.connect(shaper);
    shaper.connect(filter);
    filter.connect(engine);
    // Misfire: normally fully open, it dips for a moment when a damaged engine misfires.
    const misfire = context.createGain();
    engine.connect(misfire);
    misfire.connect(master);

    // Burble: a slow wobble added to the engine's loudness.
    const burble = context.createOscillator();
    const burbleDepth = context.createGain();
    burble.connect(burbleDepth);
    burbleDepth.connect(engine.gain);

    // Gearbox whine: a pure tone that rises with the revs.
    const whine = context.createOscillator();
    whine.type = "triangle";
    const whineGain = context.createGain();
    whineGain.gain.value = 0;
    whine.connect(whineGain);
    whineGain.connect(master);

    // Tyre screech: noise through a narrow band-pass.
    const noise = context.createBufferSource();
    const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    noise.buffer = buffer;
    noise.loop = true;
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 1700;
    band.Q.value = 6;
    const screech = context.createGain();
    screech.gain.value = 0;
    noise.connect(band);
    band.connect(screech);
    screech.connect(master);

    for (const source of [...oscillators, sub, burble, whine, noise]) source.start();
    this.graph = {
      context,
      master,
      oscillators,
      sub,
      burble,
      drive,
      shaper,
      filter,
      engine,
      burbleDepth,
      whine,
      whineGain,
      screech,
      misfire,
    };
    return this.graph;
  }
}
