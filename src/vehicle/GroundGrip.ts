import type { Ground } from "../world/Ground";

/**
 * How the ground under the tyres changes the car. Multipliers apply to the values in
 * `GameConfig.vehicle`; `rolling` is added to its rolling resistance.
 */
export interface GroundGrip {
  /** Engine pull (wheelspin on soft ground loses some). Multiplies `engineAccel`. */
  readonly engine: number;
  /** Braking. Multiplies `brakeDecel`. */
  readonly brake: number;
  /** Extra rolling resistance in m/s² (soft ground drags at the tyres). */
  readonly rolling: number;
  /** Cornering limit. Multiplies `maxLateralAccel`. */
  readonly cornering: number;
  /** How fast the tyres kill a sideways slide. Multiplies `tyreGrip` and `lockedRearGrip`. */
  readonly tyreGrip: number;
}

/**
 * Asphalt is the reference. Paving is nearly the same. On grass the car's top speed falls from
 * about 30 m/s to about 18 m/s (65 km/h), it brakes and corners less, and the tyres hold a
 * slide less well than the car can turn, so a hard turn makes it slither sideways.
 */
export const GROUND_GRIP: Readonly<Record<Ground, GroundGrip>> = {
  asphalt: { engine: 1, brake: 1, rolling: 0, cornering: 1, tyreGrip: 1 },
  sidewalk: { engine: 1, brake: 0.95, rolling: 0.15, cornering: 0.95, tyreGrip: 0.95 },
  grass: { engine: 0.85, brake: 0.6, rolling: 2.6, cornering: 0.6, tyreGrip: 0.35 },
};
