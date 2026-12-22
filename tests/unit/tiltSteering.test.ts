import { describe, expect, it } from "vitest";
import {
  normalizeScreenAngle,
  quantizeSteer,
  smoothSteer,
  steerFromTilt,
  TILT_DEADZONE_DEG,
  TILT_FULL_LOCK_DEG,
  TILT_SMOOTHING_MS,
  upFromOrientation,
  type Vec3,
  wheelAngle,
  wrapDegrees,
} from "../../controller/tilt";

const RAD = Math.PI / 180;

/**
 * The "up" direction in the phone's axes for a phone turned `wheelDeg` clockwise (as the player
 * sees it) while the page is drawn at `screenAngle`, tipped back by `tipBackDeg` from upright.
 */
function upFor(wheelDeg: number, screenAngle: number, tipBackDeg = 30): Vec3 {
  const inPlane = Math.cos(tipBackDeg * RAD);
  const sr = -Math.sin(wheelDeg * RAD) * inPlane; // up along the screen's right
  const su = Math.cos(wheelDeg * RAD) * inPlane; // up along the screen's up
  const a = screenAngle * RAD;
  // Screen right = (cos a, -sin a), screen up = (sin a, cos a) in the phone's axes.
  return { x: sr * Math.cos(a) + su * Math.sin(a), y: -sr * Math.sin(a) + su * Math.cos(a), z: Math.sin(tipBackDeg * RAD) };
}

/** The orientation event angles that give the same "up" (beta in [-90, 90]). */
function orientationFor(up: Vec3): { beta: number; gamma: number } {
  return { beta: Math.asin(up.y) / RAD, gamma: Math.atan2(-up.x, up.z) / RAD };
}

describe("tilt steering: up direction from the orientation sensor", () => {
  it("upright portrait points up along the phone's top, flat points out of the screen", () => {
    const upright = upFromOrientation(90, 0);
    expect(upright.x).toBeCloseTo(0);
    expect(upright.y).toBeCloseTo(1);
    expect(upright.z).toBeCloseTo(0);
    const flat = upFromOrientation(0, 0);
    expect(flat.z).toBeCloseTo(1);
  });

  it("round-trips through beta and gamma for any pose", () => {
    for (const [wheel, angle, tip] of [[10, 90, 30], [-25, 270, 50], [40, 0, 20]] as const) {
      const up = upFor(wheel, angle, tip);
      const { beta, gamma } = orientationFor(up);
      const back = upFromOrientation(beta, gamma);
      expect(back.x).toBeCloseTo(up.x, 6);
      expect(back.y).toBeCloseTo(up.y, 6);
      expect(back.z).toBeCloseTo(up.z, 6);
    }
  });
});

describe("tilt steering: wheel angle", () => {
  it("is 0 when the phone is held level, in both landscape directions and in portrait", () => {
    for (const angle of [0, 90, 270]) {
      expect(wheelAngle(upFor(0, angle), angle)).toBeCloseTo(0, 6);
    }
  });

  it("is positive when the phone is turned clockwise (right), in both landscape directions", () => {
    for (const angle of [90, 270]) {
      expect(wheelAngle(upFor(20, angle), angle)).toBeCloseTo(20, 6);
      expect(wheelAngle(upFor(-20, angle), angle)).toBeCloseTo(-20, 6);
    }
  });

  it("in landscape-primary (90°) turning right raises the phone's top (it points left)", () => {
    // Phone top points left; turning clockwise tips the top upwards, so up gains a +y part.
    const up = upFor(15, 90, 0);
    expect(up.y).toBeGreaterThan(0);
    expect(up.x).toBeGreaterThan(0.9);
    expect(wheelAngle(up, 90)).toBeCloseTo(15, 6);
  });

  it("works through the orientation sensor angles, both landscapes", () => {
    for (const angle of [90, 270]) {
      const { beta, gamma } = orientationFor(upFor(12, angle, 40));
      expect(wheelAngle(upFromOrientation(beta, gamma), angle)).toBeCloseTo(12, 6);
    }
  });

  it("does not change with how far the phone is tipped back", () => {
    for (const tip of [0, 30, 60, 75]) {
      expect(wheelAngle(upFor(18, 90, tip), 90)).toBeCloseTo(18, 6);
    }
  });

  it("is undefined (null) when the phone lies nearly flat", () => {
    expect(wheelAngle(upFor(10, 90, 85), 90)).toBeNull();
    expect(wheelAngle({ x: 0, y: 0, z: 0 }, 90)).toBeNull();
  });

  it("accepts window.orientation's -90 for the second landscape", () => {
    expect(normalizeScreenAngle(-90)).toBe(270);
    expect(normalizeScreenAngle(90)).toBe(90);
    expect(normalizeScreenAngle(undefined)).toBe(0);
    expect(wheelAngle(upFor(20, 270), -90)).toBeCloseTo(20, 6);
  });
});

describe("tilt steering: steering from the wheel angle", () => {
  it("ignores the dead zone around the centre", () => {
    expect(steerFromTilt(0, 0)).toBe(0);
    expect(steerFromTilt(TILT_DEADZONE_DEG, 0)).toBe(0);
    expect(steerFromTilt(-TILT_DEADZONE_DEG, 0)).toBe(0);
    expect(steerFromTilt(TILT_DEADZONE_DEG + 0.5, 0)).toBeGreaterThan(0);
  });

  it("starts from 0 just outside the dead zone (no jump)", () => {
    expect(steerFromTilt(TILT_DEADZONE_DEG + 0.01, 0)).toBeLessThan(0.001);
  });

  it("reaches full lock at 35° and clamps beyond it", () => {
    expect(steerFromTilt(TILT_FULL_LOCK_DEG, 0)).toBeCloseTo(1, 9);
    expect(steerFromTilt(-TILT_FULL_LOCK_DEG, 0)).toBeCloseTo(-1, 9);
    expect(steerFromTilt(80, 0)).toBe(1);
    expect(steerFromTilt(-170, 0)).toBe(-1);
  });

  it("is gentle near the centre and steeper further out", () => {
    const linear = (deg: number): number => (deg - TILT_DEADZONE_DEG) / (TILT_FULL_LOCK_DEG - TILT_DEADZONE_DEG);
    expect(steerFromTilt(8, 0)).toBeLessThan(linear(8));
    expect(steerFromTilt(8, 0)).toBeGreaterThan(0);
    // Always increasing.
    let last = 0;
    for (let deg = 3; deg <= 35; deg += 1) {
      const s = steerFromTilt(deg, 0);
      expect(s).toBeGreaterThan(last);
      last = s;
    }
  });

  it("is symmetric left and right", () => {
    for (const deg of [5, 12, 20, 30]) expect(steerFromTilt(-deg, 0)).toBeCloseTo(-steerFromTilt(deg, 0), 12);
  });

  it("measures from the calibrated centre, also across ±180°", () => {
    expect(steerFromTilt(10, 10)).toBe(0);
    expect(steerFromTilt(25, 10)).toBeCloseTo(steerFromTilt(15, 0), 12);
    expect(steerFromTilt(-175, 175)).toBeCloseTo(steerFromTilt(10, 0), 12);
    // A gravity reading with the opposite sign only adds 180° to both angles.
    expect(steerFromTilt(wrapDegrees(20 + 180), wrapDegrees(0 + 180))).toBeCloseTo(steerFromTilt(20, 0), 12);
  });

  it("returns 0 for nonsense numbers", () => {
    expect(steerFromTilt(Number.NaN, 0)).toBe(0);
    expect(steerFromTilt(10, Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("tilt steering: smoothing", () => {
  it("moves part of the way per step, more for longer steps", () => {
    const short = smoothSteer(0, 1, 16);
    const long = smoothSteer(0, 1, 50);
    expect(short).toBeGreaterThan(0.2);
    expect(short).toBeLessThan(0.4);
    expect(long).toBeCloseTo(1 - Math.exp(-50 / TILT_SMOOTHING_MS), 9);
  });

  it("settles on the target within about 0.25 s at 60 readings a second (no noticeable lag)", () => {
    let s = 0;
    for (let i = 0; i < 15; i += 1) s = smoothSteer(s, 0.8, 1000 / 60);
    expect(Math.abs(s - 0.8)).toBeLessThan(0.01); // 99% there after 0.25 s
    for (let i = 0; i < 60; i += 1) s = smoothSteer(s, 0, 1000 / 60);
    expect(s).toBe(0); // Snaps exactly back to straight.
  });

  it("never stalls short of the target", () => {
    let s = 0.5;
    for (let i = 0; i < 200; i += 1) s = smoothSteer(s, 0.52, 1000 / 60);
    expect(s).toBe(0.52);
  });

  it("stays in [-1, 1] and ignores bad input", () => {
    expect(smoothSteer(0.9, 5, 1000)).toBe(1);
    expect(smoothSteer(0.3, Number.NaN, 16)).toBe(0.3);
    expect(smoothSteer(0.3, 0.6, Number.NaN)).toBe(0.3);
    expect(smoothSteer(0.3, 0.6, -5)).toBe(0.3);
  });

  it("rounds steering to 1/100 for sending, clamped", () => {
    expect(quantizeSteer(0.123)).toBe(0.12);
    expect(quantizeSteer(-0.987)).toBe(-0.99);
    expect(quantizeSteer(1.4)).toBe(1);
  });
});
