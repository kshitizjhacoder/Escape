/**
 * Sample-by-sample synthesiser for a twin-rotor rotary engine. Plain TypeScript with no
 * Web Audio types, so it runs inside an AudioWorklet, inside a ScriptProcessorNode (where
 * AudioWorklet is not allowed, e.g. a page served over plain http on the LAN) and in tests.
 *
 * Layers, in signal order:
 * 1. Exhaust pulses at the firing rate (two per eccentric-shaft turn). Every pulse differs a
 *    little in strength and timing, the two rotors are slightly unmatched and the revs wander:
 *    a lumpy "brap-brap" idle that smooths into a buzzy howl as the revs rise. A misfiring or
 *    unfuelled event is only a soft compression chuff. Turbulent noise rides on each pulse
 *    (the rasp), more under load.
 * 2. The exhaust pipe: two damped comb filters (pipe and silencer) and three body resonances
 *    (formants) that drift up a little with the revs, then soft clipping for the growl.
 * 3. Induction roar: band-passed noise, pulsed by the exhaust events, rising with throttle.
 * 4. Overrun pops: now and then a lifted-throttle event lights in the pipe (a crack and a bang).
 * 5. Starter motor: a buzzing whirr that slows on each compression stroke.
 *
 * Controls are targets; the synthesiser glides towards them itself, so nothing ever steps.
 */

/** The name the AudioWorklet processor is registered under. */
export const ENGINE_PROCESSOR = "escape-rotary-engine";

/** Everything the synthesiser follows. Set with `set()`; it glides to the new values. */
export interface SynthControls {
  /** Engine speed (eccentric shaft), rpm. Below about 30 nothing fires. */
  rpm: number;
  /** Throttle / load, 0 to 1. */
  load: number;
  /** Chance each event fires (1 healthy; less when misfiring, cranking or switched off). */
  fire: number;
  /** Pulse strength spread, timing spread, rotor imbalance, rev wander (see EngineModel.jitterFor). */
  jitterAmp: number;
  jitterTime: number;
  lope: number;
  wander: number;
  /** Pulse rise time as a fraction of the period, mean strength and rasp (EngineModel.pulseShape). */
  width: number;
  strength: number;
  rasp: number;
  /** Growl: soft-clipping drive, 1 (clean) upwards. */
  drive: number;
  /** Chance per event of an overrun pop. */
  pop: number;
  /** Starter motor loudness, 0 to 1. */
  starter: number;
  /** Induction roar loudness, 0 to 1. */
  intake: number;
}

export const SYNTH_DEFAULTS: Readonly<SynthControls> = {
  rpm: 0,
  load: 0,
  fire: 1,
  jitterAmp: 0.3,
  jitterTime: 0.05,
  lope: 0.1,
  wander: 0.01,
  width: 0.3,
  strength: 0.5,
  rasp: 0.2,
  drive: 1.5,
  pop: 0,
  starter: 0,
  intake: 0,
};

/** Glide time constants in seconds; the rest use DEFAULT_TAU. */
const TAU: Partial<Record<keyof SynthControls, number>> = { rpm: 0.045, load: 0.06, starter: 0.03, fire: 0.03 };
const DEFAULT_TAU = 0.08;
/** Controls and filter tunings are refreshed every this many samples. */
const CHUNK = 32;
/** Overall output scaling, so a typical running engine peaks around 0.6 to 0.9. */
const OUT_GAIN = 0.55;
const MAX_PULSES = 8;
/** Output level above which the soft limiter starts to bend. */
const LIMIT = 0.8;

/** Transposed direct-form II biquad. */
class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  /** Band-pass with 0 dB peak at `hz`. */
  bandpass(sampleRate: number, hz: number, q: number): void {
    const w0 = (2 * Math.PI * Math.min(hz, sampleRate * 0.45)) / sampleRate;
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * Math.cos(w0)) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** A feedback comb with a low-pass in the loop: a damped pipe resonance. */
class Comb {
  private readonly buffer: Float32Array;
  private index = 0;
  private lowpassed = 0;

  constructor(maxSamples: number) {
    this.buffer = new Float32Array(Math.max(4, Math.ceil(maxSamples) + 2));
  }

  /** `delay` in samples (fractional), `feedback` < 1, `damp` 0 (bright) to 1 (dull). */
  process(x: number, delay: number, feedback: number, damp: number): number {
    const n = this.buffer.length;
    const d = Math.min(n - 2, Math.max(1, delay));
    const whole = Math.floor(d);
    const frac = d - whole;
    const i0 = (this.index - whole + n) % n;
    const i1 = (i0 - 1 + n) % n;
    const delayed = this.buffer[i0]! * (1 - frac) + this.buffer[i1]! * frac;
    this.lowpassed += (1 - damp) * (delayed - this.lowpassed);
    const y = x + feedback * this.lowpassed;
    this.buffer[this.index] = y;
    this.index = (this.index + 1) % n;
    return y;
  }
}

export class EngineSynth {
  /** Counters for tests: exhaust events, events that fired, overrun pops. */
  events = 0;
  fired = 0;
  pops = 0;
  /** Test hook: called for every exhaust event with its strength and the wait to the next (samples). */
  onEvent: ((strength: number, intervalSamples: number) => void) | null = null;

  private readonly target: SynthControls = { ...SYNTH_DEFAULTS };
  private readonly now: SynthControls = { ...SYNTH_DEFAULTS };
  private readonly glide: Record<keyof SynthControls, number>;

  private seed: number;
  private countdown = 0;
  private rotor = 0;
  private wanderNow = 0;
  private readonly pulseAge = new Float32Array(MAX_PULSES);
  private readonly pulseWidth = new Float32Array(MAX_PULSES);
  private readonly pulseAmp = new Float32Array(MAX_PULSES);
  private nextPulse = 0;
  private popEnv = 0;
  private popDecay: number;
  private lastNoise = 0;
  private dcIn = 0;
  private dcOut = 0;
  private outDcIn = 0;
  private outDcOut = 0;
  private starterPhase = 0;
  private starterLp = 0;
  private pressureLp = 0;

  private readonly pipe: Comb;
  private readonly silencer: Comb;
  private readonly formants = [new Biquad(), new Biquad(), new Biquad()];
  private readonly intakeBand = new Biquad();

  constructor(
    private readonly sampleRate: number,
    seed = 0x2b7e1516,
  ) {
    this.seed = seed >>> 0 || 1;
    const chunkSeconds = CHUNK / sampleRate;
    const glide = {} as Record<keyof SynthControls, number>;
    for (const key of Object.keys(SYNTH_DEFAULTS) as (keyof SynthControls)[]) {
      glide[key] = 1 - Math.exp(-chunkSeconds / (TAU[key] ?? DEFAULT_TAU));
    }
    this.glide = glide;
    this.popDecay = Math.exp(-1 / (0.006 * sampleRate));
    this.pipe = new Comb(sampleRate / 60);
    this.silencer = new Comb(sampleRate / 200);
  }

  /** New targets; missing fields keep their current target. Non-finite values are ignored. */
  set(controls: Partial<SynthControls>): void {
    for (const key of Object.keys(controls) as (keyof SynthControls)[]) {
      const value = controls[key];
      if (typeof value === "number" && Number.isFinite(value)) this.target[key] = value;
    }
  }

  /** Jump straight to the targets (no glide), e.g. before the first block. */
  snap(): void {
    Object.assign(this.now, this.target);
  }

  /** Fill `out` with the next samples. */
  render(out: Float32Array): void {
    for (let start = 0; start < out.length; start += CHUNK) {
      this.step();
      this.renderChunk(out, start, Math.min(out.length, start + CHUNK));
    }
  }

  // -------------------------------------------------------------------------------------

  /** Uniform 0..1 (xorshift32: fast and repeatable for tests). */
  private random(): number {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  /** Roughly normal, mean 0, spread 1, never beyond ±3. */
  private gauss(): number {
    return (this.random() + this.random() + this.random() - 1.5) * 2;
  }

  /** Glide the controls and retune the filters for the next chunk. */
  private step(): void {
    for (const key of Object.keys(this.now) as (keyof SynthControls)[]) {
      this.now[key] += (this.target[key] - this.now[key]) * this.glide[key];
    }
    const rpm = Math.max(0, this.now.rpm);
    const sr = this.sampleRate;
    // Body and pipe resonances drift up a little as the gas heats and flows faster.
    this.formants[0]!.bandpass(sr, 150 + rpm * 0.012, 1.1);
    this.formants[1]!.bandpass(sr, 470 + rpm * 0.035, 2.2);
    this.formants[2]!.bandpass(sr, 1250 + rpm * 0.09, 2.6);
    this.intakeBand.bandpass(sr, 450 + rpm * 0.33, 1.3);
  }

  /** One exhaust event: start a pulse, maybe a pop, and schedule the next. */
  private fireEvent(): void {
    const c = this.now;
    this.events += 1;
    // Slow wander of the revs (the idle hunting), correlated over a few events.
    this.wanderNow += (this.gauss() * c.wander - this.wanderNow) * 0.2;
    const rpm = Math.max(30, c.rpm * (1 + this.wanderNow));
    const period = (this.sampleRate * 60) / (rpm * 2);

    const fires = this.random() < c.fire;
    const rotorBias = this.rotor === 0 ? 1 + c.lope : 1 - c.lope;
    this.rotor ^= 1;
    let amp: number;
    if (fires) {
      this.fired += 1;
      amp = c.strength * rotorBias * Math.max(0.15, 1 + c.jitterAmp * this.gauss());
    } else {
      amp = 0.14 * (0.8 + 0.4 * this.random());
    }
    const width = Math.min(0.004 * this.sampleRate, Math.max(0.00035 * this.sampleRate, c.width * period));
    const slot = this.nextPulse;
    this.nextPulse = (slot + 1) % MAX_PULSES;
    this.pulseAge[slot] = 0;
    this.pulseWidth[slot] = width;
    this.pulseAmp[slot] = amp;

    if (c.pop > 0 && this.random() < c.pop) {
      this.pops += 1;
      this.popEnv = 0.45 + 0.55 * this.random();
    }
    const spread = Math.min(0.45, Math.max(0, c.jitterTime));
    const interval = period * Math.min(1 + 2 * spread, Math.max(1 - 2 * spread, 1 + spread * this.gauss()));
    this.countdown += interval;
    this.onEvent?.(amp, interval);
  }

  private renderChunk(out: Float32Array, from: number, to: number): void {
    const c = this.now;
    const sr = this.sampleRate;
    const rpm = Math.max(0, c.rpm);
    const pipeDelay = sr / (92 + rpm * 0.004);
    const silencerDelay = sr / (330 + rpm * 0.012);
    const drive = Math.max(1, c.drive);
    const norm = 1 / Math.tanh(drive);
    const rasp = Math.max(0, c.rasp);
    // No air is drawn in unless the engine is turning.
    const intake = Math.max(0, c.intake) * 0.32 * Math.min(1, rpm / 400);
    const starter = Math.max(0, c.starter);
    const starterHz = 330 * (0.55 + 0.45 * Math.min(1, starter));
    const dcPole = 1 - (2 * Math.PI * 18) / sr;

    for (let i = from; i < to; i += 1) {
      if (rpm > 30) {
        this.countdown -= 1;
        if (this.countdown <= 0) this.fireEvent();
      } else {
        this.countdown = 0;
      }

      const white = this.random() * 2 - 1;

      // 1. Exhaust pulses: a quick rise and a longer fall, with turbulence riding on them.
      let pressure = 0;
      for (let p = 0; p < MAX_PULSES; p += 1) {
        const amp = this.pulseAmp[p]!;
        if (amp === 0) continue;
        const x = this.pulseAge[p]! / this.pulseWidth[p]!;
        if (x > 10) {
          this.pulseAmp[p] = 0;
          continue;
        }
        pressure += amp * x * Math.exp(1 - x);
        this.pulseAge[p] = this.pulseAge[p]! + 1;
      }
      const turbulent = pressure * (1 + rasp * 1.6 * white);

      // 4. Overrun pop: a short bang into the pipe and a crack on top.
      this.popEnv *= this.popDecay;
      const pop = this.popEnv * (0.5 + 0.9 * white);
      const crack = this.popEnv * (white - this.lastNoise) * 0.35;
      this.lastNoise = white;

      // Remove the pulses' steady pressure (DC) before the resonators.
      const raw = turbulent + pop * 0.7;
      const dc = raw - this.dcIn + dcPole * this.dcOut;
      this.dcIn = raw;
      this.dcOut = dc;

      // 2. Pipe and silencer, then the body resonances.
      const pipe = this.pipe.process(dc, pipeDelay, 0.48, 0.45);
      const silencer = this.silencer.process(dc, silencerDelay, 0.3, 0.3);
      const body = 0.45 * dc + 0.3 * pipe + 0.2 * silencer;
      const shaped =
        0.55 * body +
        1.1 * this.formants[0]!.process(body) +
        0.75 * this.formants[1]!.process(body) +
        0.4 * this.formants[2]!.process(body);
      const growl = Math.tanh(drive * shaped * 1.4) * norm;

      // 3. Induction roar, pulsed by the exhaust events.
      this.pressureLp += 0.02 * (Math.min(1.5, pressure) - this.pressureLp);
      const induction = intake > 0 ? this.intakeBand.process(white) * intake * (0.45 + 0.6 * this.pressureLp) : 0;

      // 5. Starter: a buzzing motor that labours (slows) on each compression.
      let starterSound = 0;
      if (starter > 0.001) {
        this.starterPhase += (starterHz * (1 - 0.3 * Math.min(1, pressure * 3))) / sr;
        this.starterPhase -= Math.floor(this.starterPhase);
        const tone = Math.tanh(3 * Math.sin(2 * Math.PI * this.starterPhase)) + 0.35 * Math.sin(6 * Math.PI * this.starterPhase);
        this.starterLp += 0.25 * (tone + 0.25 * white - this.starterLp);
        starterSound = this.starterLp * starter * 0.22;
      }

      const mixed = (0.85 * growl + induction + crack + starterSound) * OUT_GAIN;
      // A final DC trap keeps the output centred.
      const centred = mixed - this.outDcIn + dcPole * this.outDcOut;
      this.outDcIn = mixed;
      this.outDcOut = centred;
      // Soft limiter: untouched below 0.8, never beyond 1.
      const size = Math.abs(centred);
      out[i] = size <= LIMIT ? centred : Math.sign(centred) * (LIMIT + (1 - LIMIT) * Math.tanh((size - LIMIT) / (1 - LIMIT)));
    }
  }
}
