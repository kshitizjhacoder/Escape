import { GameConfig } from "../core/GameConfig";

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

/** Advance the vehicle by `dt` seconds. */
export function stepVehicle(
  state: VehicleState,
  rawInput: VehicleInput,
  dt: number,
): VehicleState {
  if (!Number.isFinite(dt) || dt <= 0) {
    throw new RangeError("dt must be a positive, finite number");
  }

  const c = GameConfig.vehicle;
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

  // Driving force: engine and brakes.
  let drive = 0;
  if (input.throttle > 0) {
    if (v >= 0) {
      // Engine force fades to zero at top speed.
      drive += input.throttle * c.engineAccel * Math.max(0, 1 - v / c.maxForwardSpeed);
    } else {
      // Pressing accelerator while reversing brakes the car.
      drive += input.throttle * c.brakeDecel;
    }
  }
  if (input.brake > 0) {
    if (v > 0) {
      drive -= input.brake * c.brakeDecel;
    } else {
      // Braking at rest or while reversing drives the car backwards.
      drive -= input.brake * c.engineAccel * Math.max(0, 1 - -v / c.maxReverseSpeed);
    }
  }

  // Resistance always opposes the direction of travel.
  let resist = 0;
  if (moving) {
    resist -= direction * (c.rollingResistance + c.dragCoefficient * v * v);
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
    const maxYawRate = (c.maxLateralAccel * gripScale) / Math.abs(v);
    yawRate = clamp(yawRate, -maxYawRate, maxYawRate);
  }
  const heading = state.heading + yawRate * dt;

  // Move along the heading using the average speed over the step.
  const distance = ((v + next) / 2) * dt;
  return {
    x: state.x + distance * Math.sin(heading),
    z: state.z - distance * Math.cos(heading),
    heading,
    speed: next,
  };
}
