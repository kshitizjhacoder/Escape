/**
 * The car's sounds, all made with the browser's Web Audio (no sound files):
 * - engine: a 1980s twin-rotor rotary, synthesised from its exhaust pulses (see
 *   src/audio/EngineSynth.ts): a lumpy "brap-brap" idle, a buzzy howl high up, a raspy
 *   exhaust, induction roar, and subtle pops when the throttle is lifted at high revs.
 *   It runs in an AudioWorklet; where that is not allowed (a page served over plain http on
 *   the LAN) the same synthesiser runs in a ScriptProcessorNode; without either, a simple
 *   oscillator engine stands in. In first gear (and reverse) the straight-cut gears whine;
 *   in the first two gears the engine growls; from third gear up it gets calmer.
 * - ignition: cranking is a starter whirr with the first uneven catches; switching off lets
 *   the revs die away.
 * - tyres: a screech while the car slides (handbrake skid).
 * - indicator: the tick-tock of the flasher relay.
 * - damage: a crashed engine runs rough, quieter and slightly out of tune, and misfires.
 * - crashes: two parts (src/audio/CrashSound.ts): the car's own bodywork crumpling first,
 *   then, 60 to 180 ms later, the thing that was hit (masonry, the other car, a tree, a lamp
 *   post), with debris, rattles and a fallen tree's or post's landing after. Louder, brighter
 *   and longer for harder hits.
 *
 * Browsers only allow sound after the player clicks or presses a key on the page; call
 * `resumeAudio()` from that click (the Start button does).
 */

import type { Obstacle } from "../physics/AccidentImpact";
import {
  IDLE_RPM,
  REDLINE_RPM,
  firingHz as rotaryFiringHz,
  growlFor,
  ignitionFrame,
  intakeFor,
  jitterFor,
  misfireChance,
  overrunPopChance,
  pulseShape,
  revFraction,
  whineFor,
  type Ignition,
  type Jitter,
  type PulseShape,
} from "../audio/EngineModel";
import { ENGINE_PROCESSOR, EngineSynth, type SynthControls } from "../audio/EngineSynth";
import { CrashSound, crashPlan, type CrashOptions } from "../audio/CrashSound";

export type { CrashOptions, CrashPart } from "../audio/CrashSound";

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
  /** Exhaust events per second of a twin-rotor rotary: two per turn of the eccentric shaft. */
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
  /** Soft-clipping drive of the growl, 1 (clean) upwards. */
  readonly drive: number;
  /** Tone of the synthesised rotary: its final low-pass cut-off in hertz (brighter than cutoffHz). */
  readonly toneHz: number;
  /** Cycle-to-cycle unevenness of the exhaust pulses: big at idle, small high up. */
  readonly jitter: Jitter;
  /** Shape of each exhaust pulse: sharper, harder and raspier under load. */
  readonly pulse: PulseShape;
  /** Induction roar loudness, 0 to 1. */
  readonly intake: number;
}

export function engineVoice(state: EngineState): EngineVoice {
  const throttle = Math.min(1, Math.max(0, state.throttle));
  const rpm = Math.max(IDLE_RPM, Math.min(1, Math.max(0, state.rpmFraction)) * REDLINE_RPM);
  const calm = Number(state.gear) >= 3;
  const growl = growlFor(state.gear, throttle);
  // The whine rises with road speed in the gear (here: with revs) and is loudest on the throttle.
  const whine = whineFor(state.gear, throttle, rpm);
  const whineHz = (rpm / 60) * 9;
  const cutoffHz = (380 + rpm * 0.22 + throttle * 700) * (calm ? 0.7 : 1);
  const toneHz = (1100 + rpm * 0.6 + throttle * 1500) * (calm ? 0.8 : 1);
  // A damaged engine runs rough: deeper wobble, a little out of tune, quieter, and it misfires.
  const damage = Math.min(1, Math.max(0, state.damage ?? 0));
  const volume = (0.5 + 0.35 * throttle + 0.15 * growl) * (calm ? 0.75 : 1) * (1 - 0.25 * damage);
  return {
    rpm,
    firingHz: rotaryFiringHz(rpm),
    growl,
    whine,
    whineHz,
    cutoffHz,
    volume: Math.min(1, volume),
    roughness: damage,
    burbleDepth: 0.25 * growl + 0.5 * damage,
    detune: 0.012 + 0.03 * damage,
    misfireRate: damage > 0.5 ? (damage - 0.5) * 6 : 0,
    drive: 1 + growl * 2.5,
    toneHz,
    jitter: jitterFor(rpm, damage),
    pulse: pulseShape(throttle, rpm),
    intake: intakeFor(throttle, rpm),
  };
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
  /**
   * The ignition. Missing means "running" (the engine just runs). "cranking" plays the
   * starter and the first catches; switching to "off" lets the revs die away over 0.6 s.
   */
  readonly ignition?: Ignition;
}

/** Master loudness of the engine and tyres, so the horn still stands out. */
const ENGINE_LEVEL = 0.16;
/** Extra loudness for the synthesised rotary, matched by ear-level RMS to the oscillator engine. */
const SYNTH_TRIM = 1.8;
const SCREECH_LEVEL = 0.09;
/** Loudness of crash sounds: a crash should be the loudest thing in the game. */
const CRASH_LEVEL = 0.5;
/** Throttle at or below this counts as lifted (for overrun pops). */
const LIFTED = 0.12;

/** The engine itself: the rotary synthesiser (worklet or script processor) or the oscillator stand-in. */
type EngineSource =
  | { readonly kind: "synth"; readonly node: AudioNode; readonly send: (controls: Partial<SynthControls>) => void }
  | {
      readonly kind: "oscillators";
      readonly oscillators: OscillatorNode[];
      readonly sub: OscillatorNode;
      readonly burble: OscillatorNode;
      readonly burbleDepth: GainNode;
      readonly drive: GainNode;
      readonly shaper: WaveShaperNode;
    };

interface Graph {
  readonly context: AudioContext;
  readonly master: GainNode;
  /** Tone: the engine's final low-pass. */
  readonly filter: BiquadFilterNode;
  readonly engine: GainNode;
  readonly misfire: GainNode;
  readonly whine: OscillatorNode;
  readonly whineGain: GainNode;
  readonly screech: GainNode;
  /** Null while the engine source is still loading. */
  source: EngineSource | null;
}

/** Load the rotary synthesiser as an AudioWorklet. Rejects where AudioWorklet is not allowed. */
async function workletSource(context: AudioContext): Promise<EngineSource> {
  if (!context.audioWorklet || typeof AudioWorkletNode === "undefined") throw new Error("no AudioWorklet");
  const { default: url } = await import("../audio/engineWorklet.ts?worker&url");
  await context.audioWorklet.addModule(url);
  const node = new AudioWorkletNode(context, ENGINE_PROCESSOR, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  return { kind: "synth", node, send: (controls) => node.port.postMessage(controls) };
}

/** The same synthesiser on the main thread, for pages where AudioWorklet is not allowed. */
function scriptSource(context: AudioContext): EngineSource {
  if (typeof context.createScriptProcessor !== "function") throw new Error("no ScriptProcessorNode");
  const synth = new EngineSynth(context.sampleRate, (Math.random() * 4294967295) >>> 0);
  let first = true;
  const node = context.createScriptProcessor(2048, 1, 1);
  node.onaudioprocess = (event) => synth.render(event.outputBuffer.getChannelData(0));
  return {
    kind: "synth",
    node,
    send: (controls) => {
      synth.set(controls);
      if (first) {
        synth.snap();
        first = false;
      }
    },
  };
}

/** The plain oscillator engine: two sawtooths and a square through soft clipping. */
function oscillatorSource(context: AudioContext): EngineSource {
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
  drive.connect(shaper);
  // Burble: a slow wobble added to the engine's loudness (connected in attach()).
  const burble = context.createOscillator();
  const burbleDepth = context.createGain();
  burble.connect(burbleDepth);
  for (const source of [...oscillators, sub, burble]) source.start();
  return { kind: "oscillators", oscillators, sub, burble, burbleDepth, drive, shaper };
}

export class CarAudio {
  private graph: Graph | null = null;
  private lastGrowl = -1;
  private lastTime = -1;
  /** Crash sounds go straight to the speakers, not through the engine's master (silent when paused). */
  private crashSound: CrashSound | null = null;
  /** The ignition as last seen, and when it changed (audio-clock seconds). */
  private ignition: Ignition | null = null;
  private ignitionAt = 0;
  /** The engine speed while it was last running or cranking: where the shutdown starts from. */
  private engineRpm = 0;
  private offFromRpm = 0;
  /** How long the throttle has been lifted, for overrun pops. */
  private liftedFor = 0;
  /** A slow random wobble on the gearbox whine's pitch, so it is not a pure test tone. */
  private whineWobble = 0;

  /** Follow the car. Call once per frame. Builds the sound the first time Web Audio is allowed. */
  update(input: CarSoundInput): void {
    const g = this.graph ?? this.build();
    if (!g) return;
    const t = g.context.currentTime;
    const smooth = 0.05;
    const dt = this.lastTime < 0 ? 0 : Math.min(0.1, Math.max(0, t - this.lastTime));
    this.lastTime = t;
    const v = engineVoice(input);
    const throttle = Math.min(1, Math.max(0, input.throttle));

    // Ignition: starting, running, or dying away.
    const ignition = input.ignition ?? "running";
    if (ignition !== this.ignition) {
      if (ignition === "off") this.offFromRpm = this.ignition === null ? 0 : this.engineRpm;
      this.ignition = ignition;
      this.ignitionAt = t;
    }
    const frame = ignitionFrame(ignition, t - this.ignitionAt, v.rpm, this.offFromRpm);
    if (ignition !== "off") this.engineRpm = frame.rpm;
    const on = ignition === "running";
    this.liftedFor = throttle <= LIFTED ? this.liftedFor + dt : 0;

    g.master.gain.setTargetAtTime(input.running ? 1 : 0, t, 0.08);
    const source = g.source;
    if (source?.kind === "synth") {
      const load = on ? throttle : 0;
      const pulse = pulseShape(load, frame.rpm);
      const jitter = jitterFor(frame.rpm, v.roughness);
      source.send({
        rpm: frame.rpm,
        load,
        fire: frame.fire * (1 - misfireChance(v.misfireRate, frame.rpm)),
        jitterAmp: jitter.amp,
        jitterTime: jitter.time,
        lope: jitter.lope,
        wander: jitter.wander,
        width: pulse.width,
        strength: pulse.strength,
        rasp: pulse.rasp,
        drive: v.drive,
        pop: on ? overrunPopChance(frame.rpm, throttle, this.liftedFor) : 0,
        starter: frame.starter,
        intake: on ? v.intake : intakeFor(0, frame.rpm) * 0.5,
      });
      g.filter.frequency.setTargetAtTime(v.toneHz, t, smooth);
      g.engine.gain.setTargetAtTime(ENGINE_LEVEL * SYNTH_TRIM * v.volume * frame.level, t, smooth);
    } else if (source?.kind === "oscillators") {
      this.updateOscillators(g, source, v, frame.rpm, dt, t);
      g.filter.frequency.setTargetAtTime(v.cutoffHz, t, smooth);
      g.engine.gain.setTargetAtTime(ENGINE_LEVEL * v.volume * frame.level, t, smooth);
    }

    // Gearbox whine, with a little drift in pitch so it sounds mechanical rather than electronic.
    this.whineWobble += ((Math.random() * 2 - 1) * 0.006 - this.whineWobble) * Math.min(1, dt * 4);
    const whineRpm = Math.max(0, frame.rpm);
    g.whine.frequency.setTargetAtTime((whineRpm / 60) * 9 * (1 + this.whineWobble), t, smooth);
    g.whineGain.gain.setTargetAtTime(0.05 * v.whine * frame.level * (on ? 1 : 0), t, smooth);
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
   * Two parts (see src/audio/CrashSound.ts): the car's own bodywork at the `opts.part` that hit
   * (front if missing), then the object 60 to 180 ms later; `opts.knockedDown` adds a fallen
   * tree's or post's landing. Plays even when the engine is off or wrecked. Does nothing
   * without Web Audio.
   */
  crash(what: Obstacle, strength: number, opts: CrashOptions = {}): void {
    const context = audioContext();
    if (!context) return;
    this.crashSound ??= new CrashSound(context, context.destination, CRASH_LEVEL);
    this.crashSound.play(crashPlan(what, strength, opts));
  }

  /** The oscillator stand-in follows the revs (including cranking and dying away). */
  private updateOscillators(
    g: Graph,
    source: Extract<EngineSource, { kind: "oscillators" }>,
    v: EngineVoice,
    rpm: number,
    dt: number,
    t: number,
  ): void {
    const smooth = 0.05;
    const hz = rotaryFiringHz(rpm);
    for (const [i, osc] of source.oscillators.entries()) {
      // Two slightly different pitches beat against each other: the rough idle of an old engine.
      // A damaged engine drifts further out of tune.
      osc.frequency.setTargetAtTime(hz * (i === 0 ? 1 : 1 + v.detune), t, smooth);
    }
    source.sub.frequency.setTargetAtTime(hz / 2, t, smooth);
    // Uneven firing: the loudness wobbles once per shaft turn, deeper at idle and when damaged.
    source.burble.frequency.setTargetAtTime(rpm / 60, t, smooth);
    const idleLump = 0.15 * (1 - revFraction(rpm));
    source.burbleDepth.gain.setTargetAtTime(v.burbleDepth + idleLump, t, smooth);
    // Misfire: now and then a badly damaged engine drops out for a moment.
    if (v.misfireRate > 0 && Math.random() < v.misfireRate * dt) {
      g.misfire.gain.cancelScheduledValues(t);
      g.misfire.gain.setValueAtTime(0.15, t);
      g.misfire.gain.setTargetAtTime(1, t + 0.04, 0.03);
    }
    source.drive.gain.setTargetAtTime(v.drive, t, smooth);
    // Rebuilding the clipping curve is costly; only do it when the growl changes noticeably.
    if (Math.abs(v.growl - this.lastGrowl) > 0.08) {
      source.shaper.curve = growlCurve(1 + v.growl * 4) as Float32Array<ArrayBuffer>;
      this.lastGrowl = v.growl;
    }
  }

  private build(): Graph | null {
    const context = audioContext();
    if (!context) return null;

    const master = context.createGain();
    master.gain.value = 0;
    master.connect(context.destination);

    // Engine source -> tone low-pass -> level -> misfire dip -> master.
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = 0.7;
    filter.frequency.value = 2000;
    const engine = context.createGain();
    engine.gain.value = 0;
    filter.connect(engine);
    // Misfire: normally fully open, it dips for a moment when a damaged engine misfires
    // (the oscillator stand-in only; the synthesiser misfires by itself).
    const misfire = context.createGain();
    engine.connect(misfire);
    misfire.connect(master);

    // Gearbox whine: a tone that rises with the revs.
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

    for (const source of [whine, noise]) source.start();
    const graph: Graph = { context, master, filter, engine, misfire, whine, whineGain, screech, source: null };
    this.graph = graph;

    // The engine itself loads in the background: worklet, else script processor, else oscillators.
    const attach = (source: EngineSource): void => {
      if (source.kind === "synth") {
        source.node.connect(filter);
      } else {
        source.shaper.connect(filter);
        source.burbleDepth.connect(engine.gain);
        filter.Q.value = 1.4;
      }
      graph.source = source;
    };
    workletSource(context)
      .catch(() => scriptSource(context))
      .catch(() => oscillatorSource(context))
      .then(attach)
      .catch(() => undefined);
    return graph;
  }
}
