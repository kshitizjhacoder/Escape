/**
 * The engine's ignition: off, cranking (the starter turning), or running.
 * Pure and time-driven (times in milliseconds), so it runs the same in tests as in the game.
 *
 * - `toggle(now)` is the I key or the phone's ENGINE button: off starts cranking; cranking or
 *   running switches the engine off.
 * - `update(now, fuelEmpty)` finishes cranking after `IGNITION.crankMs`. With an empty tank the
 *   crank fails (back to off), and a running engine stalls at once.
 * - Auto-start on throttle: the game starts with the engine off, but the first throttle press
 *   while off cranks the engine as if the key had been turned (`throttlePressed`). This works
 *   once per reset; after the player uses the key (I), or after a stall, they must restart it
 *   with the key. It keeps "press Start, hold W" driving the car, as before.
 * - `reset(now)` (R) puts the engine back to running.
 */

export type IgnitionState = "off" | "cranking" | "running";

/** Ignition tunables (kept here, next to the only code that uses them). */
export const IGNITION = {
  /** How long the starter turns before the engine catches, in milliseconds. */
  crankMs: 900,
} as const;

export class Ignition {
  private current: IgnitionState;
  private crankStartedAt = 0;
  private autoStartArmed: boolean;

  /** Starts off (the player turns it on) unless `running` is given. */
  constructor(initial: "off" | "running" = "off") {
    this.current = initial;
    this.autoStartArmed = initial === "off";
  }

  get state(): IgnitionState {
    return this.current;
  }

  get running(): boolean {
    return this.current === "running";
  }

  /** The key: off starts cranking; cranking or running switches off. */
  toggle(now: number): void {
    this.autoStartArmed = false;
    if (this.current === "off") {
      this.crank(now);
    } else {
      this.current = "off";
    }
  }

  /**
   * Call while the throttle is pressed. The first press with the engine off cranks it,
   * once per reset. Returns true if it started cranking.
   */
  throttlePressed(now: number): boolean {
    if (this.current !== "off" || !this.autoStartArmed) return false;
    this.autoStartArmed = false;
    this.crank(now);
    return true;
  }

  /** Advance the starter and stall the engine if the tank is empty. */
  update(now: number, fuelEmpty: boolean): void {
    if (this.current === "cranking" && now - this.crankStartedAt >= IGNITION.crankMs) {
      this.current = fuelEmpty ? "off" : "running";
    } else if (this.current === "running" && fuelEmpty) {
      this.current = "off";
    }
  }

  /** The engine dies (for example the car is wrecked). The key must be turned again. */
  stall(): void {
    this.current = "off";
    this.autoStartArmed = false;
  }

  /** R: the engine is running again. */
  reset(_now: number): void {
    this.current = "running";
    this.autoStartArmed = true;
  }

  private crank(now: number): void {
    this.current = "cranking";
    this.crankStartedAt = now;
  }
}
