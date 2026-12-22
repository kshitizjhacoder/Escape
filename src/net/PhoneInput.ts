import { NEUTRAL_INPUT, type VehicleInput } from "../vehicle/VehiclePhysics";
import type { Indicator } from "../vehicle/TurnSignal";
import { type DriveInput, INPUT } from "./protocol";

/**
 * The latest controls from the phone, and when they arrived. If nothing arrives for
 * INPUT.neutralTimeoutMs (1.5 s), the phone is treated as gone and the car gets neutral
 * input, so a dropped phone never leaves the throttle held down.
 */
export class PhoneInput {
  private latest: DriveInput | null = null;
  private receivedAt = 0;

  set(input: DriveInput, now: number): void {
    this.latest = input;
    this.receivedAt = now;
  }

  /** Forget the phone's controls at once (for example when it disconnects). */
  clear(): void {
    this.latest = null;
  }

  /** True while the phone's last message is recent enough to trust. */
  isFresh(now: number): boolean {
    return this.latest !== null && now - this.receivedAt <= INPUT.neutralTimeoutMs;
  }

  /**
   * The phone's buttons (horn, lights, engine, gear shift), its turn signal and whether it wants
   * the manual gearbox; all released / off if the phone is silent.
   */
  readButtons(now: number): {
    horn: boolean;
    lights: boolean;
    engine: boolean;
    indicator: Indicator;
    shiftUp: boolean;
    shiftDown: boolean;
    manual: boolean;
  } {
    if (!this.isFresh(now) || this.latest === null) {
      return {
        horn: false,
        lights: false,
        engine: false,
        indicator: "off",
        shiftUp: false,
        shiftDown: false,
        manual: false,
      };
    }
    return {
      horn: this.latest.horn,
      lights: this.latest.lights,
      engine: this.latest.engine,
      indicator: this.latest.indicator,
      shiftUp: this.latest.shiftUp,
      shiftDown: this.latest.shiftDown,
      manual: this.latest.manual,
    };
  }

  /** The phone's controls as car input, or neutral if they are missing or too old. */
  read(now: number): VehicleInput {
    if (!this.isFresh(now) || this.latest === null) {
      return NEUTRAL_INPUT;
    }
    return {
      throttle: this.latest.throttle,
      brake: this.latest.brake,
      steer: this.latest.steering,
      handbrake: this.latest.handbrake,
    };
  }
}

/**
 * Combine keyboard and phone input, so either can drive. Pedals take the stronger of the two,
 * steering adds up (and is clamped), and the handbrake is on if either holds it.
 */
export function mergeInputs(keyboard: VehicleInput, phone: VehicleInput): VehicleInput {
  return {
    throttle: Math.max(keyboard.throttle, phone.throttle),
    brake: Math.max(keyboard.brake, phone.brake),
    steer: Math.min(1, Math.max(-1, keyboard.steer + phone.steer)),
    handbrake: keyboard.handbrake || phone.handbrake,
  };
}
