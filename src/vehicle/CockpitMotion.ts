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
