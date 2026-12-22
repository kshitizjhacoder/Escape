import { GameConfig } from "../core/GameConfig";
import type { VehicleState } from "../vehicle/VehiclePhysics";

/**
 * What happens to the car when it hits something: how its speed changes, how much damage it
 * takes, and its health. Pure functions, so every rule is testable.
 *
 * - Buildings and other cars do not give way: the car stops on the spot. A light scrape
 *   (the car mostly moving along the wall) slides along it instead.
 * - A corner knocked by the body's own turn (the rear swinging into a post in a tight turn or
 *   a handbrake skid) checks the turn and nudges the car instead of stopping it; damage comes
 *   from that corner's speed into the obstacle.
 * - Trees and lamp posts are thin. Hit hard enough, they are knocked down (`breaksAt`): the
 *   car loses part of its speed and drives on, and the post or tree falls over. A slower knock
 *   glances the car off to the side. A tree costs more speed and damage than a lamp post.
 */

export type Obstacle = "building" | "car" | "tree" | "pole";

export interface ImpactRule {
  /** True if the car stops dead on hitting it. */
  readonly stops: boolean;
  /** Share of the speed lost in a full head-on hit (for things the car glances off). */
  readonly speedLoss: number;
  /** How strongly the car is thrown to the side, as a share of the impact speed. */
  readonly deflect: number;
  /** Health lost per m/s of impact speed above `DAMAGE_THRESHOLD`. */
  readonly damagePerMs: number;
  /** Impact speed (m/s) at which it is knocked down; Infinity if it never gives way. */
  readonly breaksAt: number;
  /** Share of the speed lost when knocking it down head-on. */
  readonly lossWhenBroken: number;
}

export const IMPACT_RULES: Record<Obstacle, ImpactRule> = {
  building: { stops: true, speedLoss: 1, deflect: 0, damagePerMs: 3.2, breaksAt: Infinity, lossWhenBroken: 1 },
  car: { stops: true, speedLoss: 1, deflect: 0, damagePerMs: 3.2, breaksAt: Infinity, lossWhenBroken: 1 },
  tree: { stops: false, speedLoss: 0.7, deflect: 0.4, damagePerMs: 2.2, breaksAt: 9, lossWhenBroken: 0.55 },
  pole: { stops: false, speedLoss: 0.4, deflect: 0.55, damagePerMs: 1.1, breaksAt: 3, lossWhenBroken: 0.25 },
};

/** Below this impact speed (m/s) a knock does no damage: parking bumps and pushing against a wall. */
export const DAMAGE_THRESHOLD = 1.5;

/**
 * When less than this share of the car's speed goes into a wall, it is a scrape: the car
 * slides along the wall instead of stopping.
 */
export const GRAZE = 0.25;

/** Health lost per m/s of speed into the wall during a scrape. */
const SCRAPE_DAMAGE_PER_MS = 0.8;

/** Full health. */
export const MAX_HEALTH = 100;

export interface ImpactResult {
  readonly state: VehicleState;
  /** Speed into the obstacle at the moment of impact, in m/s (0 when moving away from it). */
  readonly impact: number;
  /** Health lost. */
  readonly damage: number;
  /** True when the car was stopped dead (building or car). */
  readonly stopped: boolean;
  /** True when the obstacle was knocked down (a tree or a post); the caller removes it. */
  readonly breaks: boolean;
}

/**
 * Bounce of a corner knocked by the body's turn (0: the corner just stops, 1: fully elastic).
 * A little bounce, so a rear corner swinging into a post kicks the tail back a touch.
 */
export const CORNER_RESTITUTION = 0.15;

/**
 * The body's resistance to turning, per unit mass, in m² (a uniform 4.0 × 1.9 m slab:
 * (length² + width²) / 12). A knock at a corner turns the car; through the centre it does not.
 */
export function yawInertia(): number {
  const { bodyLength, bodyWidth } = GameConfig.vehicle;
  return (bodyLength * bodyLength + bodyWidth * bodyWidth) / 12;
}

/** Where on the body the car touched, as an offset from the body centre in world metres. */
export interface ContactOffset {
  readonly x: number;
  readonly z: number;
}

/**
 * The car touches an obstacle whose surface faces along (nx, nz) (pointing out of the obstacle,
 * towards the car), at `at` (offset of the touching point from the body centre; missing means
 * a hit in line with the centre). Returns the car's new motion and the damage.
 *
 * The speed of the touching point into the obstacle counts, not only the car's forward speed:
 * point speed = body speed + turn rate × lever arm. So
 * - when the car's travel drives the hit (head-on, reversing into a wall, glancing off a post)
 *   the rules below apply as before: buildings and cars stop it dead, a scrape slides along,
 *   trees and posts glance off or get knocked down;
 * - when the body's turn drives it (a rear corner swinging into a post or wall in a sharp turn
 *   or a handbrake skid), the knock stops that corner: the car's turn is checked or reversed
 *   and it is nudged a little away, as a rigid body hit at that point would be. It is not
 *   stopped dead, and the damage grows with the corner's speed.
 *
 * `firstContact` is false while the car stays touching the same thing: then nothing new is
 * damaged and only the motion into the obstacle is held back, so the car can slide round it.
 */
export function impactResponse(
  state: VehicleState,
  nx: number,
  nz: number,
  what: Obstacle,
  firstContact: boolean,
  at?: ContactOffset,
): ImpactResult {
  const rule = IMPACT_RULES[what];
  const h = state.heading;
  // Forward is (sin h, -cos h); the car's right is (cos h, sin h).
  const fx = Math.sin(h);
  const fz = -Math.cos(h);
  const rx = Math.cos(h);
  const rz = Math.sin(h);
  const omega = state.yawRate ?? 0;
  const pivot = state.pivot ?? 0;
  // `speed` and `slide` are the pivot's velocity; the centre's differs by the turn about the pivot.
  const centreSlide = (state.slide ?? 0) - omega * pivot;
  const vx = fx * state.speed + rx * centreSlide;
  const vz = fz * state.speed + rz * centreSlide;
  // Lever arm of the touching point about the centre, for a push along n. A turn moves a point
  // at offset (ax, az) with velocity omega × (-az, ax), so along n at omega × k.
  const ax = at?.x ?? 0;
  const az = at?.z ?? 0;
  const k = ax * nz - az * nx;
  const linearInto = -(vx * nx + vz * nz);
  const spinInto = -omega * k;
  const into = linearInto + spinInto;
  if (into <= 1e-9) return { state, impact: 0, damage: 0, stopped: false, breaks: false };

  /** The state with the centre moving at (wx, wz), turning at `turn`, plus `extraSlide`. */
  const back = (wx: number, wz: number, turn = omega, extraSlide = 0): VehicleState => {
    const px = wx + turn * pivot * rx;
    const pz = wz + turn * pivot * rz;
    const changed = turn !== omega;
    return {
      ...state,
      speed: px * fx + pz * fz,
      slide: px * rx + pz * rz + extraSlide,
      ...(changed ? { yawRate: turn, spin: (state.spin ?? 0) + (turn - omega) } : {}),
    };
  };

  const damageAt = (speed: number): number => (firstContact ? rule.damagePerMs * Math.max(0, speed - DAMAGE_THRESHOLD) : 0);

  if (spinInto > linearInto) {
    // The body's turn drives this corner into the obstacle: a knock at that point. The impulse
    // j along n stops the corner (with a little bounce on the first hit); with a long lever arm
    // most of it goes into checking the turn and only a little into pushing the car.
    const inertia = yawInertia();
    let j = ((1 + (firstContact ? CORNER_RESTITUTION : 0)) * into) / (1 + (k * k) / inertia);
    const breaks = !rule.stops && firstContact && into >= rule.breaksAt;
    // A post or tree that gives way only takes part of the knock.
    if (breaks) j *= rule.lossWhenBroken;
    return {
      state: back(vx + nx * j, vz + nz * j, omega + (j * k) / inertia),
      impact: into,
      damage: damageAt(into),
      stopped: false,
      breaks,
    };
  }

  // The car's travel drives the hit.
  const total = Math.hypot(vx, vz);
  const share = total > 1e-9 ? Math.min(1, linearInto / total) : 1;

  if (rule.stops) {
    if (share < GRAZE) {
      // Scrape: keep only the motion along the wall.
      const state2 = back(vx + nx * linearInto, vz + nz * linearInto);
      const damage = firstContact ? SCRAPE_DAMAGE_PER_MS * into : 0;
      return { state: state2, impact: into, damage, stopped: false, breaks: false };
    }
    const stoppedState: VehicleState =
      state.yawRate === undefined && state.spin === undefined
        ? { ...state, speed: 0, slide: 0 }
        : { ...state, speed: 0, slide: 0, yawRate: 0, spin: 0 };
    return { state: stoppedState, impact: into, damage: damageAt(into), stopped: true, breaks: false };
  }

  if (!firstContact) {
    // Still touching the trunk or post: only the part of the motion into it is held back.
    return { state: back(vx + nx * linearInto, vz + nz * linearInto), impact: 0, damage: 0, stopped: false, breaks: false };
  }

  const damage = damageAt(into);
  let side = nx * rx + nz * rz;
  if (into >= rule.breaksAt) {
    // Knocked down: the car ploughs on, slower, nudged a little away from the impact.
    const keep = 1 - rule.lossWhenBroken * share;
    return {
      state: back(vx * keep, vz * keep, omega, side * into * rule.deflect * 0.3),
      impact: into,
      damage,
      stopped: false,
      breaks: true,
    };
  }

  // A tree or post: lose speed by how square-on the hit was, and glance off to the side the
  // obstacle was not on. A dead-centre hit still throws the car a little to one side.
  const keep = 1 - rule.speedLoss * share;
  if (Math.abs(side) < 0.2) side = side < 0 ? -0.2 : 0.2;
  const state2 = back(vx * keep, vz * keep, omega, side * into * rule.deflect);
  return { state: state2, impact: into, damage, stopped: false, breaks: false };
}

/** The car's health: 100 when new, down with every crash; at 0 the car is wrecked. */
export class CarHealth {
  private value = MAX_HEALTH;

  get health(): number {
    return this.value;
  }

  /** True when the car is too damaged to drive. */
  get wrecked(): boolean {
    return this.value <= 0;
  }

  /** Damage done so far, 0 (new) to 1 (wrecked). */
  get wear(): number {
    return 1 - this.value / MAX_HEALTH;
  }

  apply(damage: number): void {
    if (damage > 0) this.value = Math.max(0, this.value - damage);
  }

  reset(): void {
    this.value = MAX_HEALTH;
  }
}
