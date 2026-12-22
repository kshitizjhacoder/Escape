import { quantizeSteer, smoothSteer, steerFromTilt, upFromOrientation, type Vec3, wheelAngle } from "./tilt";

/** Whether this page can use the tilt sensors at all. */
export type TiltSupport = "ok" | "insecure" | "unsupported";

/** iOS adds a static requestPermission() to both sensor events; other browsers do not. */
type PermissionResult = "granted" | "denied" | "default";
type WithPermission = { requestPermission?: () => Promise<PermissionResult> };

/** Gaps between sensor readings longer than this are treated as this long (smoothing). */
const MAX_STEP_MS = 200;

function orientationClass(): WithPermission | undefined {
  return typeof DeviceOrientationEvent === "undefined" ? undefined : (DeviceOrientationEvent as unknown as WithPermission);
}

function motionClass(): WithPermission | undefined {
  return typeof DeviceMotionEvent === "undefined" ? undefined : (DeviceMotionEvent as unknown as WithPermission);
}

function screenAngle(): number {
  const fromScreen = typeof screen !== "undefined" ? screen.orientation?.angle : undefined;
  if (typeof fromScreen === "number") return fromScreen;
  return (window as unknown as { orientation?: number }).orientation ?? 0;
}

/**
 * Reads the phone's tilt sensors and turns them into steering (see tilt.ts for the maths).
 *
 * - Uses the orientation sensor (beta and gamma). If the phone never reports that, it falls back
 *   to the motion sensor's gravity reading. The centre is calibrated from the first reading after
 *   `recentre()`, so a gravity reading with the opposite sign (older iOS) still steers correctly.
 * - Sensors work only on https pages (or localhost); on iOS they also need permission, asked
 *   with `requestPermission()` from a tap.
 * - Steering is passed to `onSteer` only while active, rounded to 1/100 and only on change.
 */
export class TiltSteering {
  private centre: number | null = null;
  private angle: number | null = null;
  private steer = 0;
  private sentSteer = 0;
  private lastAt: number | null = null;
  private listening = false;
  private sawOrientation = false;
  private active = false;
  private readings = 0;

  constructor(
    private readonly onSteer: (steer: number) => void,
    private readonly onReading: () => void = () => undefined,
  ) {}

  static support(): TiltSupport {
    // Check https first: on a plain http page browsers hide the sensor classes entirely, so
    // "no sensor" there really means "not https".
    if (!window.isSecureContext) return "insecure";
    if (!orientationClass() && !motionClass()) return "unsupported";
    return "ok";
  }

  /** True on iOS, where a tap must grant the sensors before they report anything. */
  static needsPermission(): boolean {
    return typeof orientationClass()?.requestPermission === "function";
  }

  /** True once the phone has reported at least one tilt reading. */
  get hasReading(): boolean {
    return this.readings > 0;
  }

  /**
   * Ask for the sensors (iOS). Call it straight from a tap: both requests are made before
   * anything is awaited, because iOS only allows them during the tap. True when allowed (or
   * when the browser does not ask).
   */
  requestPermission(): Promise<boolean> {
    const orientation = orientationClass()?.requestPermission;
    const motion = motionClass()?.requestPermission;
    if (typeof orientation !== "function") return Promise.resolve(true);
    const asks = [orientation.call(DeviceOrientationEvent)];
    if (typeof motion === "function") asks.push(motion.call(DeviceMotionEvent));
    return Promise.all(asks)
      .then((results) => results[0] === "granted")
      .catch(() => false);
  }

  /** Start reading the sensors (once). */
  listen(): void {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener("deviceorientation", this.onOrientation);
    window.addEventListener("devicemotion", this.onMotion);
    // Turning the phone between portrait and landscape (or landscape to the other landscape):
    // the old angle was measured against the old screen axes, so forget it and take the next
    // reading as the centre.
    const restart = (): void => this.forgetCentre();
    screen.orientation?.addEventListener?.("change", restart);
    window.addEventListener("orientationchange", restart);
  }

  /** Steering goes to `onSteer` only while active. Turning it on or off starts from straight. */
  setActive(active: boolean): void {
    this.active = active;
    this.steer = 0;
    this.sentSteer = 0;
  }

  /** Take the phone's current pose as straight ahead (or the next reading, if none yet). */
  recentre(): void {
    this.centre = this.angle;
    this.steer = 0;
    this.lastAt = null;
    this.emit();
  }

  /** Forget the centre and the last angle; the next reading becomes straight ahead. */
  private forgetCentre(): void {
    this.angle = null;
    this.recentre();
  }

  private readonly onOrientation = (event: DeviceOrientationEvent): void => {
    // Browsers without the sensor send one event with nulls.
    if (event.beta === null || event.gamma === null) return;
    this.sawOrientation = true;
    this.handle(upFromOrientation(event.beta, event.gamma));
  };

  private readonly onMotion = (event: DeviceMotionEvent): void => {
    if (this.sawOrientation) return; // The orientation sensor is smoother; use it when present.
    const g = event.accelerationIncludingGravity;
    if (!g || g.x === null || g.y === null || g.z === null) return;
    this.handle({ x: g.x, y: g.y, z: g.z });
  };

  private handle(up: Vec3): void {
    this.readings += 1;
    const angle = wheelAngle(up, screenAngle());
    if (angle !== null) {
      this.angle = angle;
      if (this.centre === null) this.centre = angle;
      const now = performance.now();
      const dt = this.lastAt === null ? MAX_STEP_MS : Math.min(MAX_STEP_MS, now - this.lastAt);
      this.lastAt = now;
      this.steer = smoothSteer(this.steer, steerFromTilt(angle, this.centre), dt);
      this.emit();
    }
    this.onReading();
  }

  private emit(): void {
    if (!this.active) return;
    const steer = quantizeSteer(this.steer);
    if (steer === this.sentSteer) return;
    this.sentSteer = steer;
    this.onSteer(steer);
  }
}
