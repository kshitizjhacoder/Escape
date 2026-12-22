/** Which way the turn signal is flashing. */
export type Indicator = "off" | "left" | "right";

export const INDICATORS: readonly Indicator[] = ["off", "left", "right"];

/** One full flash (on, then off), in milliseconds: 85 flashes a minute, like a real car. */
export const BLINK_PERIOD_MS = 700;

/** Steering past this (towards the signalled side) counts as turning. */
const TURNING = 0.35;
/** After turning, the signal switches itself off once the wheel comes back inside this. */
const STRAIGHT = 0.1;

/**
 * The turn signal stalk. Pressing a side switches that signal on; pressing it again (or the
 * other side) switches it off or over. Like a real car, the signal switches itself off when
 * the wheel comes back to straight after a turn.
 * Used by the game (keyboard Q / E) and by the phone (arrow buttons), so both behave the same.
 */
export class TurnSignal {
  private current: Indicator = "off";
  private since = 0;
  private turned = false;

  get state(): Indicator {
    return this.current;
  }

  /** Press the left or right signal at time `now` (ms). */
  press(side: "left" | "right", now: number): void {
    this.set(this.current === side ? "off" : side, now);
  }

  /** Set the signal directly (for example from the phone). */
  set(state: Indicator, now: number): void {
    if (state === this.current) return;
    this.current = state;
    this.since = now;
    this.turned = false;
  }

  /** Follow the steering (-1 left to 1 right): switch off after a completed turn. */
  update(steer: number, now: number): void {
    if (this.current === "off") return;
    const towards = this.current === "left" ? -steer : steer;
    if (towards > TURNING) this.turned = true;
    else if (this.turned && towards < STRAIGHT) this.set("off", now);
  }

  /** True while the lamp is lit: it flashes, starting lit the moment it is switched on. */
  lampOn(now: number): boolean {
    if (this.current === "off") return false;
    return (now - this.since) % BLINK_PERIOD_MS < BLINK_PERIOD_MS / 2;
  }
}
