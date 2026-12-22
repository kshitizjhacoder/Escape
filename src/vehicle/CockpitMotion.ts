import { GameConfig } from "../core/GameConfig";

/**
 * Pure camera-motion helpers for the cockpit view.
 * Positive pitch looks up. Positive roll leans the view to the left.
 */

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Keep a look-around angle inside the cabin limits. */
export function clampLookYaw(yaw: number): number {
  return clamp(yaw, -GameConfig.cockpit.maxLookYaw, GameConfig.cockpit.maxLookYaw);
}

/** Move `current` towards `target` by at most `maxStep`, without overshooting. */
export function approach(current: number, target: number, maxStep: number): number {
  const delta = target - current;
  if (Math.abs(delta) <= maxStep) {
    return target;
  }
  return current + Math.sign(delta) * maxStep;
}

/** Frame-rate independent smoothing towards `target`. */
export function lowPass(current: number, target: number, dt: number, rate: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

export interface CockpitSway {
  readonly pitch: number;
  readonly roll: number;
}

/**
 * Camera tilt from the car's motion.
 * Accelerating tilts the nose up, braking tilts it down. Cornering leans the view outwards.
 * The lean grows with speed, so a stopped car does not lean.
 */
export function cockpitSway(accel: number, steer: number, speed: number, maxSpeed: number): CockpitSway {
  const c = GameConfig.cockpit;
  const pitch = clamp(accel * c.accelPitchGain, -c.maxSwayPitch, c.maxSwayPitch);
  const speedFactor = clamp(Math.abs(speed) / maxSpeed, 0, 1);
  // Right turn (steer > 0): the body leans outward, to the left, which is positive roll.
  const roll = clamp(clamp(steer, -1, 1) * speedFactor * c.maxSwayRoll, -c.maxSwayRoll, c.maxSwayRoll);
  return { pitch, roll };
}

/**
 * Gauge needle rotation (about the dial's Z axis) for a reading from 0 to 1.
 * 0 points lower-left, 1 points lower-right, and 0.5 points straight up.
 */
export function needleAngle(fraction: number): number {
  const sweep = GameConfig.cockpit.needleSweep;
  return sweep - clamp(fraction, 0, 1) * 2 * sweep;
}

/** Number of pretend gears used by the rev counter and the gear display. */
export const TACH_GEARS = 5;

/** Speed from m/s to whole km/h, as the speedometer shows it (reverse reads as positive). */
export function toKmh(speed: number): number {
  return Math.round(Math.abs(speed) * 3.6);
}

/** Speedometer needle position from 0 to 1, for a dial reading 0 to `GameConfig.cockpit.speedoMaxKmh`. */
export function speedoFraction(speed: number): number {
  return clamp((Math.abs(speed) * 3.6) / GameConfig.cockpit.speedoMaxKmh, 0, 1);
}

/** Below this speed (m/s) the car counts as standing still for the gear display. */
const STANDSTILL = 0.3;

/**
 * Gear shown on the dashboard. There is no real gearbox: the gear follows the same speed
 * bands as the rev counter. "R" while reversing; at a standstill "N", or "1" with the
 * throttle pressed.
 */
export function gearFor(speed: number, maxSpeed: number, throttle: number): string {
  if (speed < -STANDSTILL) return "R";
  if (Math.abs(speed) < STANDSTILL) return throttle > 0 ? "1" : "N";
  const band = clamp(speed / maxSpeed, 0, 1) * TACH_GEARS;
  return String(Math.min(TACH_GEARS, Math.floor(band) + 1));
}

/**
 * Rev-counter reading from 0 to 1. There is no gearbox yet, so this pretends there are
 * five gears: revs climb through each speed band and drop at each shift. At rest it
 * shows idle, plus a blip when the throttle is pressed.
 */
export function tachFraction(speed: number, maxSpeed: number, throttle: number): number {
  const t = clamp(throttle, 0, 1);
  const s = clamp(Math.abs(speed) / maxSpeed, 0, 1);
  if (s < 0.01) {
    return clamp(0.12 + 0.25 * t, 0, 1);
  }
  const band = s * TACH_GEARS;
  const withinGear = band - Math.min(Math.floor(band), TACH_GEARS - 1);
  return clamp(0.3 + 0.6 * withinGear + 0.05 * t, 0, 1);
}
