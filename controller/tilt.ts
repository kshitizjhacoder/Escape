/**
 * Tilt steering maths (pure, no DOM): the phone is held sideways like a steering wheel, and
 * turning it about the axis that comes straight out of the screen steers the car.
 *
 * How the angle is found:
 * 1. Get the "up" direction (opposite to gravity) in the phone's own axes: x to the right of the
 *    portrait screen, y to its top, z out of the screen. It comes from the orientation sensor's
 *    beta and gamma (`upFromOrientation`), or from the motion sensor's gravity reading.
 * 2. Turn that into the axes of the screen as the page is currently drawn (portrait, or either
 *    landscape), using the screen orientation angle.
 * 3. The wheel angle is the angle of "up" within the screen plane: atan2 of its sideways part
 *    against its upward part. Turning the phone clockwise (right) gives a positive angle.
 *
 * Why not read beta or gamma directly: in landscape the wheel angle is mostly beta, but beta and
 * gamma swap roles and jump by 180° as the phone is tipped back past upright, and the sign flips
 * between the two landscape directions. The gravity vector has no such jumps, and the in-screen
 * angle does not depend on how far the phone is tipped back, so it is the robust choice. Only
 * when the phone lies nearly flat is the angle undefined; then the last value is kept.
 */

/** Degrees of wheel turn ignored around the centre, so a resting hand does not wobble. */
export const TILT_DEADZONE_DEG = 2;
/** Degrees of wheel turn (from the centre) that give full lock. */
export const TILT_FULL_LOCK_DEG = 35;
/**
 * Slope of the response at the centre, relative to a straight line (1 = linear). Below 1 the
 * first few degrees steer gently and the rest catches up, so small corrections are easy.
 */
export const TILT_CENTRE_SLOPE = 0.5;
/** Smoothing time constant in milliseconds: removes sensor jitter without a noticeable lag. */
export const TILT_SMOOTHING_MS = 50;
/**
 * When the in-screen part of "up" is shorter than this (the phone is within about 11° of lying
 * flat), the wheel angle is undefined and the last value is kept.
 */
export const TILT_MIN_PLANE = 0.2;

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const RAD = Math.PI / 180;

/**
 * The "up" direction in the phone's axes, from DeviceOrientationEvent beta and gamma (degrees).
 * The W3C angles rotate the phone by alpha about z, then beta about x, then gamma about y, so
 * up = Ry(-gamma) · Rx(-beta) · (0, 0, 1). Alpha (compass heading) does not matter.
 * Upright portrait (beta 90) gives (0, 1, 0); flat on a table gives (0, 0, 1).
 */
export function upFromOrientation(betaDeg: number, gammaDeg: number): Vec3 {
  const b = betaDeg * RAD;
  const g = gammaDeg * RAD;
  return { x: -Math.sin(g) * Math.cos(b), y: Math.sin(b), z: Math.cos(b) * Math.cos(g) };
}

/** An angle in degrees brought into (-180, 180]. */
export function wrapDegrees(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/**
 * The screen orientation angle in degrees, 0, 90, 180 or 270, from `screen.orientation.angle`
 * or the older `window.orientation` (which says -90 for 270).
 */
export function normalizeScreenAngle(angle: number | null | undefined): number {
  if (typeof angle !== "number" || !Number.isFinite(angle)) return 0;
  return ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
}

/**
 * Wheel angle in degrees (positive = phone turned clockwise = steer right), from the "up"
 * direction in the phone's axes and the screen orientation angle (degrees; 90 = the phone is
 * turned anticlockwise so its top points left, 270 = the other landscape).
 * Returns null when the phone lies too flat for the angle to mean anything.
 *
 * The screen's right and up directions in the phone's axes are (cos a, -sin a) and (sin a, cos a).
 * Turning the phone clockwise by an angle makes "up" lean towards the screen's left by that
 * angle, so the wheel angle is atan2(-upRight, upUp).
 */
export function wheelAngle(up: Vec3, screenAngleDeg: number): number | null {
  const a = normalizeScreenAngle(screenAngleDeg) * RAD;
  const right = up.x * Math.cos(a) - up.y * Math.sin(a);
  const upward = up.x * Math.sin(a) + up.y * Math.cos(a);
  const length = Math.hypot(up.x, up.y, up.z);
  if (!(length > 0) || Math.hypot(right, upward) / length < TILT_MIN_PLANE) return null;
  return Math.atan2(-right, upward) / RAD;
}

/**
 * Steering (-1…1, right positive) from the wheel angle and the calibrated centre angle.
 * The difference is wrapped, so a centre near ±180° works, and so does a motion sensor that
 * reports gravity with the opposite sign (that only adds 180° to both angles).
 * Dead zone of 2°, full lock at 35°, gentle near the centre, clamped to [-1, 1].
 */
export function steerFromTilt(angleDeg: number, centreDeg: number): number {
  if (!Number.isFinite(angleDeg) || !Number.isFinite(centreDeg)) return 0;
  const turned = wrapDegrees(angleDeg - centreDeg);
  const magnitude = Math.abs(turned);
  if (magnitude <= TILT_DEADZONE_DEG) return 0;
  // 0 just outside the dead zone, 1 at full lock, so there is no jump.
  const x = Math.min(1, (magnitude - TILT_DEADZONE_DEG) / (TILT_FULL_LOCK_DEG - TILT_DEADZONE_DEG));
  const curved = x * (TILT_CENTRE_SLOPE + (1 - TILT_CENTRE_SLOPE) * x);
  return Math.sign(turned) * Math.min(1, curved);
}

/**
 * One step of a low-pass filter: moves `previous` towards `target` by the share that a time
 * constant of TILT_SMOOTHING_MS allows in `dtMs`. Independent of the sensor rate. Snaps to the
 * target once within 0.002, so it settles exactly (on 0 when the phone is centred).
 */
export function smoothSteer(previous: number, target: number, dtMs: number, tauMs = TILT_SMOOTHING_MS): number {
  if (!Number.isFinite(target)) return previous;
  const dt = Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;
  const share = tauMs > 0 ? 1 - Math.exp(-dt / tauMs) : 1;
  const next = previous + (target - previous) * share;
  return Math.max(-1, Math.min(1, Math.abs(target - next) < 0.002 ? target : next));
}

/** Steering rounded to 1/100 for sending: the car cannot feel less, and it saves messages. */
export function quantizeSteer(steer: number): number {
  return Math.max(-1, Math.min(1, Math.round(steer * 100) / 100));
}
