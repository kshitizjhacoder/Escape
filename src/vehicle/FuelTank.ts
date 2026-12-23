/**
 * The fuel tank, as a fraction from 0 (empty) to 1 (full). Pure: the game calls `burn`
 * once per physics step.
 *
 * Burn rate (tank fractions per second) goes from `idlePerSecond` with the foot off to
 * `hardPerSecond` at full throttle and full revs, so a full tank lasts about 8 minutes of
 * hard driving and about 2 hours of idling. Nothing burns while the engine is off.
 */

/** Fuel tunables (kept here, next to the only code that uses them). */
export const FUEL = {
  /** Full throttle at full revs: a full tank lasts 8 minutes. */
  hardPerSecond: 1 / (8 * 60),
  /** Engine idling: a full tank lasts 2 hours. */
  idlePerSecond: 1 / (2 * 60 * 60),
  /** Share of the extra burn that comes from the throttle; the rest comes from the revs. */
  throttleShare: 0.6,
  /** Below this the low-fuel warning shows. */
  lowFraction: 0.15,
} as const;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** Tank fractions burned per second at this throttle and rev fraction (both 0..1). */
export function burnRate(rpmFraction: number, throttle: number): number {
  const load = FUEL.throttleShare * clamp01(throttle) + (1 - FUEL.throttleShare) * clamp01(rpmFraction);
  return FUEL.idlePerSecond + (FUEL.hardPerSecond - FUEL.idlePerSecond) * load;
}

export class FuelTank {
  private level: number;

  constructor(fraction = 1) {
    this.level = clamp01(fraction);
  }

  /** How full the tank is, 0 to 1. */
  get fraction(): number {
    return this.level;
  }

  get empty(): boolean {
    return this.level <= 0;
  }

  /** True below 15%: the warning lamp and the amber HUD bar. */
  get low(): boolean {
    return this.level < FUEL.lowFraction;
  }

  /** Burn fuel for `dt` seconds. Nothing burns while the engine is not running. */
  burn(dt: number, rpmFraction: number, throttle: number, running: boolean): void {
    if (!running || !(dt > 0) || this.level <= 0) return;
    this.level = Math.max(0, this.level - burnRate(rpmFraction, throttle) * dt);
  }

  /** Set the level directly (dev and tests). */
  set(fraction: number): void {
    this.level = clamp01(fraction);
  }

  refill(): void {
    this.level = 1;
  }
}
