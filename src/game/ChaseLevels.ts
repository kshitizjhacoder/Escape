/**
 * The rules of a police chase. Get out of the police's sight and stay out for the cool-down to
 * escape; each escape goes up a level, with more police cars and a longer cool-down. Wrecking the
 * car or running out of fuel during a chase is a bust, and R tries the same level again.
 */

export type ChasePhase = "free" | "chase" | "cooldown" | "escaped" | "busted";

export const CHASE = {
  /** Police cars on level 1; one more each level, up to `maxPolice`. */
  firstPolice: 2,
  maxPolice: 10,
  /** Seconds out of sight to escape on level 1, more each level, and the most. */
  cooldownBase: 10,
  cooldownPerLevel: 2,
  cooldownMax: 20,
  /** Fuel burns this many times faster during a chase. */
  fuelFactor: 2.5,
  /** Quiet seconds after an escape before the next chase. The caller applies it, not ChaseLevels. */
  breather: 10,
  /** Seconds "escaped" lasts before "free". */
  escapedShow: 4,
} as const;

/** Leftover seconds below this are rounding from adding up steps, not time still to run. */
const TIME_EPS = 1e-6;

/** Whole levels gone up since level 1; 0 for anything that is not a level. */
function levelsUp(level: number): number {
  return level > 1 ? Math.floor(level) - 1 : 0;
}

/** How many police cars hunt the player on this level. */
export function policeFor(level: number): number {
  return Math.min(CHASE.maxPolice, CHASE.firstPolice + levelsUp(level));
}

/** Seconds the player must stay out of sight to escape on this level. */
export function cooldownFor(level: number): number {
  return Math.min(CHASE.cooldownMax, CHASE.cooldownBase + CHASE.cooldownPerLevel * levelsUp(level));
}

export interface ChaseInput {
  /** Police cars are on the road. */
  readonly active: boolean;
  /** They have lost sight of the player. */
  readonly searching: boolean;
  readonly wrecked: boolean;
  readonly fuelEmpty: boolean;
}

export type ChaseChange = "started" | "lost" | "found" | "escaped" | "busted" | null;

export class ChaseLevels {
  private currentLevel = 1;
  private currentPhase: ChasePhase = "free";
  private bustReason: "wreck" | "fuel" | null = null;
  /** Seconds left of the cool-down, or of showing "escaped". */
  private timer = 0;

  get level(): number {
    return this.currentLevel;
  }

  get phase(): ChasePhase {
    return this.currentPhase;
  }

  /** Seconds left to stay out of sight; 0 when not cooling down. */
  get cooldownLeft(): number {
    return this.currentPhase === "cooldown" ? this.timer : 0;
  }

  /** How much of the cool-down is done, 0 to 1. */
  get cooldownFraction(): number {
    return this.currentPhase === "cooldown" ? 1 - this.timer / cooldownFor(this.currentLevel) : 0;
  }

  get bustedBy(): "wreck" | "fuel" | null {
    return this.bustReason;
  }

  /** How many times faster fuel burns now. */
  get fuelFactor(): number {
    return this.chased ? CHASE.fuelFactor : 1;
  }

  /** One physics step. Returns what changed, once. */
  step(dt: number, input: ChaseInput): ChaseChange {
    const time = dt > 0 && Number.isFinite(dt) ? dt : 0;

    // A bust wins over an escape in the same step.
    if (this.chased && (input.wrecked || input.fuelEmpty)) {
      this.bustReason = input.wrecked ? "wreck" : "fuel";
      return this.enter("busted", 0, "busted");
    }

    switch (this.currentPhase) {
      case "free":
        return input.active ? this.enter("chase", 0, "started") : null;
      case "chase":
        return input.searching ? this.enter("cooldown", cooldownFor(this.currentLevel), "lost") : null;
      case "cooldown":
        if (!input.searching) return this.enter("chase", 0, "found");
        if (!this.runDown(time)) return null;
        this.currentLevel += 1;
        return this.enter("escaped", CHASE.escapedShow, "escaped");
      case "escaped":
        return this.runDown(time) ? this.enter("free", 0, null) : null;
      case "busted":
        return null;
    }
  }

  /** The same level again, from the start. */
  retry(): void {
    this.bustReason = null;
    this.enter("free", 0, null);
  }

  /** Jump to a level, before its chase starts (dev and tests). */
  startAt(level: number): void {
    this.currentLevel = Math.max(1, Math.floor(level) || 1);
    this.retry();
  }

  private get chased(): boolean {
    return this.currentPhase === "chase" || this.currentPhase === "cooldown";
  }

  private enter(phase: ChasePhase, timer: number, change: ChaseChange): ChaseChange {
    this.currentPhase = phase;
    this.timer = timer;
    return change;
  }

  /** Take time off the timer. True once it has run out. */
  private runDown(time: number): boolean {
    this.timer -= time;
    return this.timer <= TIME_EPS;
  }
}
