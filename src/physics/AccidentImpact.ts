import type { VehicleState } from "../vehicle/VehiclePhysics";

/**
 * What happens to the car when it hits something: how its speed changes, how much damage it
 * takes, and its health. Pure functions, so every rule is testable.
 *
 * - Buildings and other cars do not give way: the car stops on the spot. A light scrape
 *   (the car mostly moving along the wall) slides along it instead.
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
 * The car touches an obstacle whose surface faces along (nx, nz) (pointing out of the obstacle,
 * towards the car). Returns the car's new speed and slide, and the damage.
 * `firstContact` is false while the car stays touching the same thing: then a tree or a post
 * only holds the car out (no new loss of speed or damage), so the car can slide round it.
 */
export function impactResponse(
  state: VehicleState,
  nx: number,
  nz: number,
  what: Obstacle,
  firstContact: boolean,
): ImpactResult {
  const rule = IMPACT_RULES[what];
  const h = state.heading;
  // Forward is (sin h, -cos h); the car's right is (cos h, sin h).
  const fx = Math.sin(h);
  const fz = -Math.cos(h);
  const rx = Math.cos(h);
  const rz = Math.sin(h);
  const slide = state.slide ?? 0;
  const vx = fx * state.speed + rx * slide;
  const vz = fz * state.speed + rz * slide;
  const into = -(vx * nx + vz * nz);
  const total = Math.hypot(vx, vz);
  if (into <= 0 || total < 1e-9) return { state, impact: 0, damage: 0, stopped: false, breaks: false };

  const share = into / total;
  const back = (wx: number, wz: number, extraSlide = 0): VehicleState => ({
    ...state,
    speed: wx * fx + wz * fz,
    slide: wx * rx + wz * rz + extraSlide,
  });

  if (rule.stops) {
    if (share < GRAZE) {
      // Scrape: keep only the motion along the wall.
      const state2 = back(vx + nx * into, vz + nz * into);
      const damage = firstContact ? SCRAPE_DAMAGE_PER_MS * into : 0;
      return { state: state2, impact: into, damage, stopped: false, breaks: false };
    }
    const damage = firstContact ? rule.damagePerMs * Math.max(0, into - DAMAGE_THRESHOLD) : 0;
    return { state: { ...state, speed: 0, slide: 0 }, impact: into, damage, stopped: true, breaks: false };
  }

  if (!firstContact) {
    // Still touching the trunk or post: only the part of the motion into it is held back.
    return { state: back(vx + nx * into, vz + nz * into), impact: 0, damage: 0, stopped: false, breaks: false };
  }

  const damage = rule.damagePerMs * Math.max(0, into - DAMAGE_THRESHOLD);
  let side = nx * rx + nz * rz;
  if (into >= rule.breaksAt) {
    // Knocked down: the car ploughs on, slower, nudged a little away from the impact.
    const keep = 1 - rule.lossWhenBroken * share;
    return {
      state: back(vx * keep, vz * keep, side * into * rule.deflect * 0.3),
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
  const state2 = back(vx * keep, vz * keep, side * into * rule.deflect);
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
