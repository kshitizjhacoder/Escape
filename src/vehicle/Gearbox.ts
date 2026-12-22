import { GameConfig } from "../core/GameConfig";
import { clamp, gearFor, lowPass, tachFraction } from "./CockpitMotion";

/**
 * The gearbox: automatic (the default) or manual.
 *
 * Automatic is the car as it always was: the physics uses the plain `vehicle` handling and the
 * gear and rev counter are only for show (`gearFor` / `tachFraction`). Nothing here changes it.
 *
 * Manual (X / Z, or the phone's UP / DOWN in tilt mode) has gears R, N and 1 to 5 with real
 * ratios. The engine rpm follows the wheels through the gear; the drive comes from a torque
 * curve times the ratio, so 1st pulls hard and runs out at 47 km/h while 5th pulls gently all
 * the way to top speed. Off the throttle the engine brakes the car, more in low gears. Each
 * shift cuts the drive for 0.2 s. The limiter cuts the drive at 7500 rpm, and a shift that
 * would spin the engine past 8000 rpm is refused ("TOO FAST" on the display).
 */

export type GearboxMode = "auto" | "manual";
export type Gear = "R" | "N" | "1" | "2" | "3" | "4" | "5";

/** Gear order for shifting: down goes left, up goes right. */
const ORDER: readonly Gear[] = ["R", "N", "1", "2", "3", "4", "5"];

/** What the engine does to the car this step (manual only), for `stepVehicle`. */
export interface EnginePower {
  /** Drive along the car's forward axis in m/s² (negative in reverse), before ground grip. */
  readonly push: number;
  /** Engine braking in m/s². It always opposes the motion and never reverses the car. */
  readonly drag: number;
}

/** What the gear display and rev counter show. */
export interface GearReading {
  readonly gear: string;
  /** Rev counter position, 0 to 1 (0 to `tachMaxRpm`). */
  readonly rpmFraction: number;
}

const NO_POWER: EnginePower = { push: 0, drag: 0 };

function clamp01(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0;
}

/** Engine rpm per m/s of road speed in this gear (0 in neutral). */
export function rpmPerSpeed(gear: Gear): number {
  if (gear === "N") return 0;
  const c = GameConfig.gearbox;
  return (c.ratios[gear] * c.finalDrive * 60) / (2 * Math.PI * c.wheelRadius);
}

/** Engine rpm the wheels force at this speed in this gear (direction ignored). */
export function wheelRpm(gear: Gear, speed: number): number {
  return Math.abs(speed) * rpmPerSpeed(gear);
}

/** Engine torque at this rpm, as a share of peak (linear between the curve's points). */
export function torqueShare(rpm: number): number {
  const curve = GameConfig.gearbox.torqueCurve;
  const first = curve[0];
  const last = curve[curve.length - 1];
  if (!first || !last) return 1;
  if (rpm <= first[0]) return first[1];
  for (let i = 1; i < curve.length; i += 1) {
    const a = curve[i - 1];
    const b = curve[i];
    if (a && b && rpm <= b[0]) return a[1] + ((b[1] - a[1]) * (rpm - a[0])) / (b[0] - a[0]);
  }
  return last[1];
}

/**
 * Engine rpm in a gear. In neutral the throttle revs it freely; in gear it follows the wheels,
 * but never drops below idle, and pulling away the slipping clutch lets it rev up a little.
 */
export function engineRpmFor(gear: Gear, speed: number, throttle: number): number {
  const c = GameConfig.gearbox;
  const t = clamp01(throttle);
  if (gear === "N") return c.idleRpm + t * (c.limiterRpm - c.idleRpm);
  return Math.max(wheelRpm(gear, speed), c.idleRpm + t * c.launchRpm);
}

/** Drive and engine braking in a gear (manual), with the limiter cutting the drive when `cut`. */
export function enginePower(gear: Gear, speed: number, throttle: number, cut: boolean): EnginePower {
  if (gear === "N") return NO_POWER;
  const c = GameConfig.gearbox;
  const t = clamp01(throttle);
  const ratio = c.ratios[gear];
  const rpm = engineRpmFor(gear, speed, t);
  const direction = gear === "R" ? -1 : 1;
  const push = cut || rpm >= c.limiterRpm ? 0 : direction * t * torqueShare(rpm) * ratio * c.accelPerRatio;
  // Engine braking: only once the clutch is fully in (wheels turning the engine above idle).
  const wheel = wheelRpm(gear, speed);
  const drag =
    wheel > c.idleRpm
      ? (1 - t) * c.engineBrakeAccel * (ratio / c.ratios["1"]) * (0.3 + 0.7 * Math.min(1, wheel / c.limiterRpm))
      : 0;
  return { push, drag };
}

/** Below this speed (m/s) the car counts as stopped when picking a gear. */
const STANDSTILL = 0.3;

/**
 * The gear to drop into when the player switches to manual on the move: the gear the automatic
 * display showed, moved up if that would rev too high. Stopped: 1st (R when rolling back).
 */
export function fittingGear(speed: number): Gear {
  if (speed < -STANDSTILL) return "R";
  if (Math.abs(speed) < STANDSTILL) return "1";
  const shown = gearFor(speed, GameConfig.vehicle.maxForwardSpeed, 1);
  let index = Math.max(ORDER.indexOf("1"), ORDER.indexOf(shown as Gear));
  while (index < ORDER.length - 1 && wheelRpm(ORDER[index] ?? "5", speed) > 0.93 * GameConfig.gearbox.limiterRpm) {
    index += 1;
  }
  return ORDER[index] ?? "5";
}

export class Gearbox {
  private currentMode: GearboxMode = "auto";
  private currentGear: Gear = "N";
  /** Seconds left of the current shift (drive cut). */
  private shiftLeft = 0;
  /** Seconds left of the "refused" signal. */
  private deniedLeft = 0;
  /** True while the rev limiter has cut the drive. */
  private limiterCut = false;
  /** Engine rpm as shown and heard (follows the real rpm quickly but smoothly). */
  private shownRpm: number = GameConfig.gearbox.idleRpm;

  get mode(): GearboxMode {
    return this.currentMode;
  }

  /** The selected gear in manual ("N" in auto, where the display works the gear out itself). */
  get gear(): Gear {
    return this.currentGear;
  }

  /** True for a moment after a shift was refused (too fast for that gear, or for reverse). */
  get denied(): boolean {
    return this.deniedLeft > 0;
  }

  /** True while a shift is under way (drive cut). */
  get shifting(): boolean {
    return this.shiftLeft > 0;
  }

  /** Engine rpm in manual (smoothed). */
  get rpm(): number {
    return this.shownRpm;
  }

  /** Switch between automatic and manual. Going manual picks the gear that fits the speed. */
  setMode(mode: GearboxMode, speed: number): void {
    if (mode === this.currentMode) return;
    this.currentMode = mode;
    this.shiftLeft = 0;
    this.deniedLeft = 0;
    this.limiterCut = false;
    this.currentGear = mode === "manual" ? fittingGear(speed) : "N";
  }

  /** One gear up (R → N → 1 → … → 5). Returns false if nothing changed. */
  shiftUp(speed: number): boolean {
    if (this.currentMode !== "manual") return false;
    const next = ORDER[ORDER.indexOf(this.currentGear) + 1];
    return next ? this.engage(next, speed) : false;
  }

  /** One gear down (5 → … → 1 → N → R). Returns false if nothing changed or it was refused. */
  shiftDown(speed: number): boolean {
    if (this.currentMode !== "manual") return false;
    const next = ORDER[ORDER.indexOf(this.currentGear) - 1];
    return next ? this.engage(next, speed) : false;
  }

  /**
   * The engine's push and braking for this physics step, or undefined in automatic (the physics
   * then uses its own engine model, exactly as before). Nothing while the engine is not running
   * or during a shift (clutch down).
   */
  power(speed: number, throttle: number, running: boolean): EnginePower | undefined {
    if (this.currentMode !== "manual") return undefined;
    if (!running || this.shiftLeft > 0) return NO_POWER;
    return enginePower(this.currentGear, speed, throttle, this.limiterCut);
  }

  /** Advance timers, the limiter and the shown rpm by one physics step. */
  update(dt: number, speed: number, throttle: number, running: boolean): void {
    const c = GameConfig.gearbox;
    this.shiftLeft = Math.max(0, this.shiftLeft - dt);
    this.deniedLeft = Math.max(0, this.deniedLeft - dt);
    if (this.currentMode !== "manual") {
      this.shownRpm = tachFraction(speed, GameConfig.vehicle.maxForwardSpeed, throttle) * c.tachMaxRpm;
      return;
    }
    const t = running ? clamp01(throttle) : 0;
    let target: number;
    if (this.currentGear === "N") {
      // Free revving: climbs to the limiter, which bounces it back down.
      if (this.shownRpm >= c.limiterRpm - 30) this.limiterCut = true;
      else if (this.shownRpm < c.limiterRpm - 3 * c.limiterHysteresis) this.limiterCut = false;
      target = this.limiterCut ? c.limiterRpm - 5 * c.limiterHysteresis : c.idleRpm + t * (c.limiterRpm + 400 - c.idleRpm);
    } else {
      const raw = engineRpmFor(this.currentGear, speed, t);
      if (raw >= c.limiterRpm) this.limiterCut = true;
      else if (raw < c.limiterRpm - c.limiterHysteresis) this.limiterCut = false;
      // During a shift the foot is off: the revs fall (upshift) or rise (downshift) to the new gear.
      target = this.shiftLeft > 0 ? engineRpmFor(this.currentGear, speed, 0) : raw;
    }
    this.shownRpm = lowPass(this.shownRpm, Math.min(c.tachMaxRpm, target), dt, c.rpmFollowRate);
  }

  /** What the gear display and the rev counter show (automatic: the old speed-band display). */
  reading(speed: number, throttle: number): GearReading {
    if (this.currentMode !== "manual") {
      const max = GameConfig.vehicle.maxForwardSpeed;
      return { gear: gearFor(speed, max, throttle), rpmFraction: tachFraction(speed, max, throttle) };
    }
    return { gear: this.currentGear, rpmFraction: clamp01(this.shownRpm / GameConfig.gearbox.tachMaxRpm) };
  }

  /** Back to automatic, in neutral, at idle (R reset). */
  reset(): void {
    this.currentMode = "auto";
    this.currentGear = "N";
    this.shiftLeft = 0;
    this.deniedLeft = 0;
    this.limiterCut = false;
    this.shownRpm = GameConfig.gearbox.idleRpm;
  }

  private engage(gear: Gear, speed: number): boolean {
    const c = GameConfig.gearbox;
    const tooFastForReverse = gear === "R" && Math.abs(speed) > c.reverseEngageSpeed;
    const overRev = wheelRpm(gear, speed) > c.maxEngageRpm;
    if (tooFastForReverse || overRev) {
      this.deniedLeft = c.deniedTime;
      return false;
    }
    this.currentGear = gear;
    this.shiftLeft = gear === "N" ? 0 : c.shiftTime;
    this.deniedLeft = 0;
    this.limiterCut = false;
    return true;
  }
}
