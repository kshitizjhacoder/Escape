import { type DriveInput, INPUT, NEUTRAL_DRIVE } from "../src/net/protocol";

/** Fraction of the steering area's width a thumb drags for full lock. */
export const FULL_LOCK_DRAG = 0.35;
/** Small drags below this steering amount count as straight ahead, so a resting thumb does not wobble. */
export const STEER_DEADZONE = 0.04;
/** How far the drawn wheel turns at full lock, in degrees. */
export const WHEEL_VISUAL_DEGREES = 135;

/**
 * Steering from a horizontal thumb drag: `dx` pixels from where the thumb went down, in an
 * area `width` pixels wide. Right is positive. Full lock is reached at 35% of the width.
 */
export function steerFromDrag(dx: number, width: number): number {
  if (!(width > 0) || !Number.isFinite(dx)) return 0;
  const raw = Math.max(-1, Math.min(1, dx / (width * FULL_LOCK_DRAG)));
  if (Math.abs(raw) < STEER_DEADZONE) return 0;
  // Rescale so steering starts from 0 just outside the dead zone, without a jump.
  return Math.sign(raw) * ((Math.abs(raw) - STEER_DEADZONE) / (1 - STEER_DEADZONE));
}

export type InputMessage = { readonly type: "input"; readonly seq: number } & DriveInput;

function same(a: DriveInput, b: DriveInput): boolean {
  return (
    a.steering === b.steering &&
    a.throttle === b.throttle &&
    a.brake === b.brake &&
    a.handbrake === b.handbrake &&
    a.horn === b.horn &&
    a.lights === b.lights &&
    a.engine === b.engine &&
    a.indicator === b.indicator &&
    a.shiftUp === b.shiftUp &&
    a.shiftDown === b.shiftDown &&
    a.manual === b.manual
  );
}

/**
 * Decides when the phone sends its controls: any change goes out on the next tick
 * (ticks run 30 times a second), and the current controls are re-sent every 500 ms even
 * if nothing changed. That repeat is the heartbeat the game uses to know the phone is there.
 * Each message carries a sequence number that goes up by one.
 */
export class InputSender {
  /**
   * Send on every tick, not only on change. Used on the WebRTC data channel, which drops lost
   * messages instead of resending them: a lost "pedal released" is then fixed 33 ms later.
   */
  everyTick = false;
  private state: DriveInput = NEUTRAL_DRIVE;
  private sentState: DriveInput | null = null;
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private seq = 0;

  constructor(
    private readonly send: (message: InputMessage) => void,
    private readonly now: () => number,
  ) {}

  get current(): DriveInput {
    return this.state;
  }

  update(state: DriveInput): void {
    this.state = state;
  }

  /** Call every INPUT.sendIntervalMs. Returns true if it sent a message. */
  tick(): boolean {
    const now = this.now();
    const changed = this.sentState === null || !same(this.state, this.sentState);
    if (!changed && !this.everyTick && now - this.lastSentAt < INPUT.heartbeatMs) {
      return false;
    }
    this.seq += 1;
    this.send({ type: "input", seq: this.seq, ...this.state });
    this.sentState = this.state;
    this.lastSentAt = now;
    return true;
  }
}
