/**
 * Pure numbers behind the engine sound: a 1980s twin-rotor rotary (Wankel) engine.
 *
 * A twin-rotor rotary fires one exhaust pulse per rotor per turn of the eccentric shaft,
 * so two exhaust events per shaft turn. At idle the ports overlap and the pulses come out
 * uneven ("brap-brap"): big cycle-to-cycle differences in strength and timing, and the two
 * rotors not quite matched. Higher up the pulses even out into a smooth, buzzy howl.
 *
 * Nothing here touches Web Audio, so all of it is unit-tested in Node.
 */

export const IDLE_RPM = 850;
/** The rev counter's full scale (rpmFraction 1). */
export const REDLINE_RPM = 8000;
/** Exhaust events per eccentric-shaft turn: one per rotor. */
export const ROTORS = 2;

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** 0 at idle (or below), 1 at the redline. */
export function revFraction(rpm: number): number {
  return clamp01((rpm - IDLE_RPM) / (REDLINE_RPM - IDLE_RPM));
}

/** Smooth 0-to-1 step between `from` and `to`. */
export function smoothstep(from: number, to: number, x: number): number {
  const t = clamp01((x - from) / (to - from));
  return t * t * (3 - 2 * t);
}

/** Exhaust events per second: two per turn of the eccentric shaft. */
export function firingHz(rpm: number): number {
  return (Math.max(0, rpm) / 60) * ROTORS;
}

/** Growl by gear: strong in first and second, calmer from third. */
export const GROWL_BY_GEAR: Readonly<Record<string, number>> = {
  N: 0.35,
  R: 0.8,
  "1": 1,
  "2": 0.85,
  "3": 0.5,
  "4": 0.38,
  "5": 0.3,
};

/** Straight-cut first and reverse gears whine; the others are helical and nearly quiet. */
export const WHINE_BY_GEAR: Readonly<Record<string, number>> = { R: 1, "1": 1, "2": 0.15 };

/** How rough and loud the growl is, 0 to 1. */
export function growlFor(gear: string, throttle: number): number {
  return (GROWL_BY_GEAR[gear] ?? 0.5) * (0.55 + 0.45 * clamp01(throttle));
}

/** Gearbox whine loudness, 0 to 1: rises with the revs in the gear and is loudest on the throttle. */
export function whineFor(gear: string, throttle: number, rpm: number): number {
  const w = (WHINE_BY_GEAR[gear] ?? 0) * (0.35 + 0.65 * clamp01(throttle)) * Math.min(1, (rpm - IDLE_RPM) / 1500);
  return Math.max(0, w);
}

/** Cycle-to-cycle unevenness of the exhaust pulses. */
export interface Jitter {
  /** Spread of pulse strength (standard deviation, as a fraction of the mean). */
  readonly amp: number;
  /** Spread of pulse timing (standard deviation, as a fraction of the firing period). */
  readonly time: number;
  /** How unmatched the two rotors are: one rotor's pulses are (1 + lope), the other's (1 - lope). */
  readonly lope: number;
  /** Slow wandering of the revs (fraction of rpm): the idle "hunts". */
  readonly wander: number;
}

/** Strong at idle (the lumpy idle), small at high revs; a damaged engine is rougher everywhere. */
export function jitterFor(rpm: number, damage = 0): Jitter {
  const low = (1 - revFraction(rpm)) ** 2;
  const d = clamp01(damage);
  return {
    amp: 0.08 + 0.37 * low + 0.3 * d,
    time: 0.01 + 0.09 * low + 0.08 * d,
    lope: 0.03 + 0.17 * low + 0.1 * d,
    wander: 0.002 + 0.014 * low + 0.02 * d,
  };
}

/** The shape of one exhaust pulse. */
export interface PulseShape {
  /** Rise time of the pulse as a fraction of the firing period: shorter (sharper) under load. */
  readonly width: number;
  /** Mean pulse strength: harder under load. */
  readonly strength: number;
  /** How much turbulent noise rides on the pulse (the raspy exhaust), 0 to 1. */
  readonly rasp: number;
}

export function pulseShape(load: number, rpm: number): PulseShape {
  const l = clamp01(load);
  return {
    width: 0.34 - 0.16 * l,
    strength: 0.45 + 0.55 * l,
    rasp: 0.12 + 0.4 * l + 0.15 * revFraction(rpm),
  };
}

/** Loudness of the intake (induction) roar, 0 to 1: rises with throttle and revs. */
export function intakeFor(throttle: number, rpm: number): number {
  return (0.1 + 0.9 * clamp01(throttle)) * (0.25 + 0.75 * revFraction(rpm));
}

/**
 * Chance that one exhaust event pops on the overrun (throttle lifted at high revs, unburnt
 * fuel lighting in the pipe). Subtle: only above 3000 rpm, fading out over a second or two
 * after the lift.
 */
export function overrunPopChance(rpm: number, throttle: number, liftedForSeconds: number): number {
  if (clamp01(throttle) > 0.12 || rpm < 3000) return 0;
  const high = clamp01((rpm - 3000) / 4000);
  return 0.035 * high * Math.exp(-Math.max(0, liftedForSeconds) / 1.5);
}

/** Chance that one exhaust event misfires, from misfires per second at the current revs. */
export function misfireChance(misfiresPerSecond: number, rpm: number): number {
  const hz = firingHz(rpm);
  if (hz <= 0 || !(misfiresPerSecond > 0)) return 0;
  return clamp01(misfiresPerSecond / hz);
}

// ------------------------------------------------------------------ ignition

export type Ignition = "off" | "cranking" | "running";

/** What the ignition does to the engine sound at a moment. */
export interface IgnitionFrame {
  /** Engine speed to synthesise (may be below idle while cranking or dying). */
  readonly rpm: number;
  /** Chance each exhaust event actually fires (the rest are just compression chuffs). */
  readonly fire: number;
  /** Loudness of the starter motor whirr, 0 to 1. */
  readonly starter: number;
  /** Multiplier on the engine's loudness, 0 to 1. */
  readonly level: number;
}

/** About how long the starter turns before the engine runs. */
export const CRANK_SECONDS = 0.9;
/** How long the revs take to die away when the ignition is switched off. */
export const SHUTDOWN_SECONDS = 0.6;
/** Engine speed while the starter turns it. */
export const CRANK_RPM = 240;

/**
 * Starting: the starter whirrs and turns the engine over at about 240 rpm; from 0.35 s the
 * first uneven catches, by 0.9 s it fires every time and flares a little above idle.
 */
export function crankEnvelope(seconds: number): IgnitionFrame {
  const t = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const starter = t < 0.05 ? t / 0.05 : t < 0.7 ? 1 : Math.max(0, 1 - (t - 0.7) / 0.25);
  const fire = t < 0.35 ? 0 : 0.2 + 0.8 * smoothstep(0.35, CRANK_SECONDS, t);
  const rpm = CRANK_RPM + (IDLE_RPM * 1.25 - CRANK_RPM) * smoothstep(0.42, 1.0, t);
  const level = 0.55 + 0.45 * smoothstep(0.35, CRANK_SECONDS, t);
  return { rpm, fire, starter, level };
}

/** Switching off: the fuel stops, the revs and loudness die away over 0.6 s. */
export function shutdownEnvelope(seconds: number, fromRpm: number): IgnitionFrame {
  const x = clamp01(seconds / SHUTDOWN_SECONDS);
  const from = Number.isFinite(fromRpm) ? Math.max(0, fromRpm) : 0;
  // Never running: nothing to die away.
  if (from === 0) return { rpm: 0, fire: 0, starter: 0, level: 0 };
  return { rpm: from * (1 - x) ** 1.5, fire: 0, starter: 0, level: (1 - x) ** 2 };
}

/**
 * The ignition frame for `ignition`, `seconds` after it last changed.
 * `runningRpm` is the engine's own speed (used when running); `fromRpm` is the speed it had
 * when switched off (0 if it was never running: then it is simply silent).
 */
export function ignitionFrame(
  ignition: Ignition,
  seconds: number,
  runningRpm: number,
  fromRpm: number,
): IgnitionFrame {
  if (ignition === "cranking") return crankEnvelope(seconds);
  if (ignition === "off") return shutdownEnvelope(seconds, fromRpm);
  return { rpm: runningRpm, fire: 1, starter: 0, level: 1 };
}
