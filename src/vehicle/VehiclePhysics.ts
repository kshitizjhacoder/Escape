import { GameConfig } from "../core/GameConfig";
import type { Ground } from "../world/Ground";
import type { EnginePower } from "./Gearbox";
import { GROUND_GRIP, type GroundGrip } from "./GroundGrip";

/**
 * Arcade vehicle model (bicycle model on the ground plane).
 *
 * Conventions:
 * - Heading 0 faces -Z. Positive heading turns the car to the right (towards +X).
 * - Positive speed is forward, negative speed is reverse. Units are metres and seconds.
 * - `step` is a pure function: it returns a new state and never changes its input.
 *   It runs on the fixed timestep, so results do not depend on the frame rate.
 */

export interface VehicleState {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly speed: number;
  /**
   * Sideways speed in m/s (positive slides to the car's right). Near zero while the tyres
   * grip; the handbrake locks the rear wheels, the tail steps out and the car slides.
   * Missing means zero.
   */
  readonly slide?: number;
  /**
   * Turn rate in the last step, in rad/s (positive turns right). Collisions use it to work out
   * how fast a corner of the body swings into something. Missing means zero.
   */
  readonly yawRate?: number;
  /**
   * The point the body turns about, in metres forward of the body centre (negative is behind).
   * Gripping, a car turns about its rear axle, so the front sweeps wide and the rear overhang
   * swings out a little; with the handbrake the locked rear slides and the car turns about the
   * front axle, so the tail swings right out. `speed` and `slide` are the velocity of this
   * point. Missing means the rear axle.
   */
  readonly pivot?: number;
  /**
   * Extra turn rate in rad/s from a knock (a corner hitting something), dying away as the tyres
   * scrub it off. Missing means zero.
   */
  readonly spin?: number;
}

/** Where the rear axle is, in metres forward of the body centre (negative: behind it). */
export function rearAxleOffset(): number {
  const c = GameConfig.vehicle;
  return -(c.bodyLength / 2 - c.rearOverhang);
}

/** Where the front axle is, in metres forward of the body centre. */
export function frontAxleOffset(): number {
  return rearAxleOffset() + GameConfig.vehicle.wheelbase;
}

export interface VehicleInput {
  /** Accelerator, 0 to 1. */
  readonly throttle: number;
  /** Brake (or reverse when stopped), 0 to 1. */
  readonly brake: number;
  /** Steering, -1 (full left) to 1 (full right). */
  readonly steer: number;
  /** Handbrake held. */
  readonly handbrake: boolean;
}

export const REST_STATE: VehicleState = { x: 0, z: 0, heading: 0, speed: 0 };

export const NEUTRAL_INPUT: VehicleInput = {
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Advance the vehicle by `dt` seconds on `ground` (asphalt if not given). Grass drags at the
 * tyres, pulls and brakes less, and grips less (see `GROUND_GRIP`).
 *
 * `power` is the manual gearbox's engine output (see `Gearbox`). Without it (automatic, the
 * default) the car uses its own simple engine: pull fading to zero at top speed, and the brake
 * held at a standstill reverses. With it, the engine's push and engine braking replace that,
 * and the brake only ever slows the car (reverse is the R gear).
 */
export function stepVehicle(
  state: VehicleState,
  rawInput: VehicleInput,
  dt: number,
  ground: Ground = "asphalt",
  power?: EnginePower,
): VehicleState {
  if (!Number.isFinite(dt) || dt <= 0) {
    throw new RangeError("dt must be a positive, finite number");
  }

  const c = GameConfig.vehicle;
  const g = GROUND_GRIP[ground];
  const engineAccel = c.engineAccel * g.engine;
  const brakeDecel = c.brakeDecel * g.brake;
  const input: VehicleInput = {
    throttle: clamp(rawInput.throttle, 0, 1),
    brake: clamp(rawInput.brake, 0, 1),
    steer: clamp(rawInput.steer, -1, 1),
    handbrake: rawInput.handbrake,
  };

  const v = state.speed;
  // Resistance applies at any non-zero speed, so a slow car still comes to a full stop.
  const moving = v !== 0;
  const direction = Math.sign(v);

  if (power) {
    return finishStep(state, input, dt, g, manualSpeed(v, input, dt, power, g));
  }

  // Driving force: engine and brakes.
  let drive = 0;
  if (input.throttle > 0) {
    if (v >= 0) {
      // Engine force fades to zero at top speed.
      drive += input.throttle * engineAccel * Math.max(0, 1 - v / c.maxForwardSpeed);
    } else {
      // Pressing accelerator while reversing brakes the car.
      drive += input.throttle * brakeDecel;
    }
  }
  if (input.brake > 0) {
    if (v > 0) {
      drive -= input.brake * brakeDecel;
    } else {
      // Braking at rest or while reversing drives the car backwards.
      drive -= input.brake * engineAccel * Math.max(0, 1 - -v / c.maxReverseSpeed);
    }
  }

  // Resistance always opposes the direction of travel.
  let resist = 0;
  if (moving) {
    resist -= direction * (c.rollingResistance + g.rolling + c.dragCoefficient * v * v);
    if (input.handbrake) {
      resist -= direction * c.handbrakeDecel;
    }
  }

  let next = v + (drive + resist) * dt;

  // Resistance alone must never reverse the car. Stop it at zero instead.
  const driving = drive !== 0;
  if (!driving && moving && Math.sign(next) !== direction) {
    next = 0;
  }
  // Braking a forward-moving car stops it at zero. Only a held brake at rest reverses.
  if (input.brake > 0 && v > 0 && next < 0) {
    next = 0;
  }
  next = clamp(next, -c.maxReverseSpeed, c.maxForwardSpeed);

  return finishStep(state, input, dt, g, next);
}

/**
 * New road speed with the manual gearbox: the engine's push (scaled by the ground's grip),
 * engine braking and resistance, and brakes that slow the car in either direction but never
 * reverse it. Resistance and engine braking alone never reverse it either.
 */
function manualSpeed(v: number, input: VehicleInput, dt: number, power: EnginePower, g: GroundGrip): number {
  const c = GameConfig.vehicle;
  const direction = Math.sign(v);
  const push = power.push * g.engine;
  let slowing = 0;
  if (v !== 0) {
    slowing += c.rollingResistance + g.rolling + c.dragCoefficient * v * v + Math.max(0, power.drag);
    if (input.handbrake) slowing += c.handbrakeDecel;
    slowing += input.brake * c.brakeDecel * g.brake;
  }
  let next = v + (push - direction * slowing) * dt;
  // Slowing forces stop the car at zero; only the engine's push can take it the other way.
  if (v !== 0 && Math.sign(next) !== direction && Math.sign(push) !== -direction) next = 0;
  return clamp(next, -c.maxReverseSpeed, c.maxForwardSpeed);
}

/** Steering, grip, slide and position for a step whose new road speed is `next`. */
function finishStep(state: VehicleState, input: VehicleInput, dt: number, g: GroundGrip, next: number): VehicleState {
  const c = GameConfig.vehicle;
  const v = state.speed;

  // Steering: the front wheels turn less at higher speed.
  const steerAngle =
    (input.steer * c.maxSteerAngle) / (1 + Math.abs(v) * c.steerSpeedFalloff);
  let yawRate = (v * Math.tan(steerAngle)) / c.wheelbase;

  // Grip limit: sideways acceleration (speed × yaw rate) cannot exceed maxLateralAccel.
  // The handbrake loosens the rear and allows more rotation, for drifting.
  const gripScale = input.handbrake ? c.handbrakeYawBoost : 1;
  if (input.handbrake) {
    yawRate *= c.handbrakeYawBoost;
  }
  if (v !== 0) {
    const maxYawRate = (c.maxLateralAccel * g.cornering * gripScale) / Math.abs(v);
    yawRate = clamp(yawRate, -maxYawRate, maxYawRate);
  }
  // A knock from a collision keeps the body turning for a moment, scrubbed off by the tyres.
  const spinBefore = state.spin ?? 0;
  yawRate += spinBefore;
  let spin = spinBefore * Math.exp(-c.spinDamping * dt);
  if (Math.abs(spin) < 1e-4) spin = 0;
  const turn = yawRate * dt;
  const heading = state.heading + turn;

  // The point the body turns about: the rear axle while the tyres grip, moving smoothly to the
  // front axle while the handbrake locks the rear (so the tail swings out).
  const rearPivot = rearAxleOffset();
  const pivotTarget = input.handbrake && v !== 0 ? frontAxleOffset() : rearPivot;
  const pivotBefore = state.pivot ?? rearPivot;
  const shift = c.pivotShiftRate * dt;
  const pivot =
    Math.abs(pivotTarget - pivotBefore) <= shift ? pivotTarget : pivotBefore + Math.sign(pivotTarget - pivotBefore) * shift;

  // Skid. The car's momentum does not turn with the body: after the body turns by `turn`,
  // part of the forward speed now points sideways (and part of the sideways speed forwards).
  // Gripping tyres then cancel the sideways speed. With the handbrake the rear wheels are
  // locked and grip far less, so the sideways speed builds up and the car slides; when the
  // handbrake is let go, grip returns and the car straightens out over a moment.
  const slideBefore = state.slide ?? 0;
  let forward = next * Math.cos(turn) + slideBefore * Math.sin(turn);
  let slide = slideBefore * Math.cos(turn) - next * Math.sin(turn);
  const grip = (input.handbrake ? c.lockedRearGrip : c.tyreGrip) * g.tyreGrip * dt;
  slide = Math.abs(slide) <= grip ? 0 : slide - Math.sign(slide) * grip;
  // Rotating speed into a slide must never speed the car up overall.
  if (Math.abs(forward) > Math.abs(next)) forward = next;
  if (Math.abs(forward) < 1e-9) forward = 0;

  // Move the pivot using the average forward speed over the step, plus the slide; the body
  // centre then sits `pivot` metres behind it along the new heading. Driving straight the
  // heading does not change, so this is the same as moving the centre.
  const distance = ((v + forward) / 2) * dt;
  const sideways = ((slideBefore + slide) / 2) * dt;
  const fx = Math.sin(heading);
  const fz = -Math.cos(heading);
  const swingX = pivot * (Math.sin(state.heading) - fx);
  const swingZ = pivot * (-Math.cos(state.heading) - fz);
  // The car's right is (cos h, sin h): heading 0 faces -Z, so its right is +X.
  return {
    x: state.x + swingX + distance * fx + sideways * Math.cos(heading),
    z: state.z + swingZ + distance * fz + sideways * Math.sin(heading),
    heading,
    speed: forward,
    slide,
    yawRate,
    pivot,
    spin,
  };
}
