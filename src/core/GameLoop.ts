/**
 * Fixed-timestep accumulator.
 *
 * Real frame time is collected and converted into a whole number of
 * simulation steps. Rendering happens once per frame; physics and game logic
 * always advance by exactly `step` seconds, so results do not depend on the
 * frame rate.
 */
export class FixedTimestepLoop {
  private accumulator = 0;

  constructor(
    private readonly step: number,
    private readonly maxFrameTime: number,
  ) {
    if (step <= 0) {
      throw new RangeError("step must be positive");
    }
    if (maxFrameTime < step) {
      throw new RangeError("maxFrameTime must be at least one step");
    }
  }

  /**
   * Add real elapsed time and return how many fixed steps to run now.
   * Frame times larger than maxFrameTime are clamped (for example after a tab was hidden).
   */
  advance(frameSeconds: number): number {
    if (!Number.isFinite(frameSeconds) || frameSeconds < 0) {
      throw new RangeError("frameSeconds must be a finite, non-negative number");
    }
    const clamped = Math.min(frameSeconds, this.maxFrameTime);
    this.accumulator += clamped;

    let steps = 0;
    while (this.accumulator >= this.step) {
      this.accumulator -= this.step;
      steps += 1;
    }
    return steps;
  }

  /** Fraction of a step left over, for smooth rendering later (0 to 1). */
  get alpha(): number {
    return this.accumulator / this.step;
  }

  reset(): void {
    this.accumulator = 0;
  }
}
