import { audioContext } from "../vehicle/CarAudio";

/**
 * The police sirens, made with Web Audio (no sound files): each is a buzzy electronic horn whose
 * pitch sweeps slowly up and down (wail) and changes to a quick sweep (yelp) when the car is
 * close. Loudness, tone, left/right place and Doppler shift follow where the car is and how it
 * moves relative to the listener. The two sirens have their own pitch and sweep speeds, so they
 * are heard as two cars.
 *
 * It uses the shared audio context from `CarAudio`, so `resumeAudio()` from the Start click lets
 * it play. Without Web Audio (tests) it makes no sound but still counts `audible`.
 */

export interface SirenSource {
  x: number;
  z: number;
  vx: number;
  vz: number;
  on: boolean;
}

interface Listener {
  x: number;
  z: number;
  heading: number;
  vx: number;
  vz: number;
}

/** Loudness of one siren right beside the player (the horn is 0.18, the engine 0.16), and of all together. */
const LEVEL = 0.13;
const MAX_TOTAL = 0.17;
/** Distance at which a siren is half as loud, and where it fades out completely, metres. */
const HALF_DISTANCE = 60;
const FADE_FROM = 220;
const FADE_TO = 340;
/** Yelp starts nearer than the first distance and ends beyond the second, so it does not flutter. */
const YELP_IN = 35;
const YELP_OUT = 42;
const SPEED_OF_SOUND = 343;
/** Quieter than this counts as silent. */
const SILENT = 0.0015;

/** Middle pitch and sweeps per second of each siren. */
const VOICES = [
  { hz: 900, wail: 0.21, yelp: 3.1 },
  { hz: 1040, wail: 0.27, yelp: 3.8 },
] as const;
/** How far the pitch sweeps each way, in cents (1200 is an octave). */
const WAIL_CENTS = 620;
const YELP_CENTS = 520;

interface Voice {
  readonly oscillators: readonly { readonly node: OscillatorNode; readonly ratio: number }[];
  readonly wail: GainNode;
  readonly yelp: GainNode;
  readonly tone: BiquadFilterNode;
  readonly gain: GainNode;
  /** Null in browsers without a stereo panner: the siren then stays in the middle. */
  readonly pan: StereoPannerNode | null;
}

/** What one siren sounds like from where the listener is. */
interface Heard {
  gain: number;
  readonly toneHz: number;
  readonly pan: number;
  readonly doppler: number;
  readonly distance: number;
}

function hear(listener: Listener, source: SirenSource): Heard {
  const dx = source.x - listener.x;
  const dz = source.z - listener.z;
  const distance = Math.hypot(dx, dz);
  // Direction to the siren; it shrinks to nothing within 3 m, so nothing jumps as a car goes past.
  const ux = dx / Math.max(3, distance);
  const uz = dz / Math.max(3, distance);
  const right = ux * Math.cos(listener.heading) + uz * Math.sin(listener.heading);
  const towardsSource = listener.vx * ux + listener.vz * uz;
  const towardsListener = -(source.vx * ux + source.vz * uz);
  const doppler = (SPEED_OF_SOUND + towardsSource) / Math.max(200, SPEED_OF_SOUND - towardsListener);
  const fade = Math.min(1, Math.max(0, (FADE_TO - distance) / (FADE_TO - FADE_FROM)));
  return {
    gain: source.on ? (LEVEL * fade) / (1 + distance / HALF_DISTANCE) : 0,
    toneHz: 1300 + 4200 * Math.exp(-distance / 110),
    pan: 0.8 * right,
    doppler: Math.min(1.3, Math.max(0.75, doppler)),
    distance,
  };
}

export class PoliceSirens {
  private context: AudioContext | null = null;
  private readonly voices: (Voice | undefined)[] = [];
  private readonly yelping: boolean[] = [];
  private count = 0;

  /** How many sirens can be heard now (0 to 2). */
  get audible(): number {
    return this.count;
  }

  /**
   * Follow the cars. Call once per frame, also while paused (with `playing` false), so the sirens
   * go quiet. Source i always keeps voice i; only the first two sound.
   */
  update(listener: Listener, sources: readonly SirenSource[], playing: boolean): void {
    const heard = VOICES.map((_, i) => {
      const source = sources[i];
      return playing && source ? hear(listener, source) : null;
    });
    const total = heard.reduce((sum, h) => sum + (h?.gain ?? 0), 0);
    const trim = total > MAX_TOTAL ? MAX_TOTAL / total : 1;
    this.count = 0;
    heard.forEach((h, i) => {
      const gain = h ? h.gain * trim : 0;
      const on = gain > SILENT;
      if (on) this.count += 1;
      const existing = this.voices[i];
      const voice = existing ?? (on ? this.build(i) : null);
      if (!voice || !this.context) return;
      const t = this.context.currentTime;
      voice.gain.gain.setTargetAtTime(on ? gain : 0, t, playing ? 0.08 : 0.05);
      if (!h || !on) return;

      const yelp = h.distance < (this.yelping[i] ? YELP_OUT : YELP_IN);
      this.yelping[i] = yelp;
      voice.wail.gain.setTargetAtTime(yelp ? 0 : WAIL_CENTS, t, 0.12);
      voice.yelp.gain.setTargetAtTime(yelp ? YELP_CENTS : 0, t, 0.12);
      // A new siren starts at its right place and pitch instead of sliding there.
      const smooth = existing ? 0.09 : 0.001;
      voice.tone.frequency.setTargetAtTime(h.toneHz, t, smooth);
      voice.pan?.pan.setTargetAtTime(h.pan, t, smooth);
      for (const o of voice.oscillators) {
        o.node.frequency.setTargetAtTime(VOICES[i]!.hz * o.ratio * h.doppler, t, smooth);
      }
    });
  }

  /** Two oscillators swept by the wail or yelp → horn band → distance low-pass → loudness → left/right. */
  private build(i: number): Voice | null {
    const context = this.context ?? audioContext();
    const spec = VOICES[i];
    if (!context || !spec) return null;
    this.context = context;

    const gain = context.createGain();
    gain.gain.value = 0;
    const pan = typeof context.createStereoPanner === "function" ? context.createStereoPanner() : null;
    if (pan) gain.connect(pan).connect(context.destination);
    else gain.connect(context.destination);

    const tone = context.createBiquadFilter();
    tone.type = "lowpass";
    tone.Q.value = 0.5;
    tone.connect(gain);
    // A horn speaker has no bass and honks in the middle.
    const cut = context.createBiquadFilter();
    cut.type = "highpass";
    cut.frequency.value = 500;
    const horn = context.createBiquadFilter();
    horn.type = "peaking";
    horn.frequency.value = 1700;
    horn.Q.value = 0.9;
    horn.gain.value = 5;
    cut.connect(horn).connect(tone);

    const sweep = (hz: number): GainNode => {
      const lfo = context.createOscillator();
      lfo.type = "triangle";
      lfo.frequency.value = hz;
      const depth = context.createGain();
      depth.gain.value = 0;
      lfo.connect(depth);
      lfo.start();
      return depth;
    };
    const wail = sweep(spec.wail);
    const yelp = sweep(spec.yelp);

    const oscillators = ([["sawtooth", 1, 0.45], ["square", 1.004, 0.25]] as const).map(([type, ratio, level]) => {
      const node = context.createOscillator();
      node.type = type;
      node.frequency.value = spec.hz * ratio;
      wail.connect(node.detune);
      yelp.connect(node.detune);
      const mix = context.createGain();
      mix.gain.value = level;
      node.connect(mix).connect(cut);
      node.start();
      return { node, ratio };
    });

    const voice: Voice = { oscillators, wail, yelp, tone, gain, pan };
    this.voices[i] = voice;
    return voice;
  }
}
