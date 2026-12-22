import { GameConfig } from "../core/GameConfig";
import { CURB_HEIGHT } from "../world/CityLayout";
import type { VehicleState } from "./VehiclePhysics";

/** Height of the drivable surface at a world point (x, z), in metres. */
export type HeightFn = (x: number, z: number) => number;

/**
 * Suspension tuning. The body is a rigid plate on four spring-damper corners; everything is
 * per unit of car mass, so no mass is needed.
 */
export const SUSPENSION = {
  /** Body bounce frequency on its springs (a family car is about 1.2 to 1.5 Hz). */
  heaveHz: 1.4,
  /** Damping ratio: below 1, so a bump leaves one small overshoot and then settles. */
  dampingRatio: 0.6,
  /** Radii of gyration of the body (m): how hard it is to pitch and to roll. */
  pitchGyration: 1.15,
  rollGyration: 0.62,
  /** Spring compression (m) after which the bump stop is hit, and how much stiffer that is. */
  bumpTravel: 0.08,
  bumpStiffness: 4,
  /** Damper blow-off: above this compression speed (m/s) the damper adds only this fraction. */
  damperKnee: 1.2,
  damperAboveKnee: 0.1,
  /** The track is the body width minus this (tyres sit inside the body). */
  trackInset: 0.35,
  /**
   * How far ahead of the axle (m) a 0.3 m tyre first touches an 18 cm kerb edge, and how much
   * it rises per metre travelled while climbing it: sqrt(0.3^2 - 0.12^2) = 0.27, 0.18 / 0.27.
   */
  tyreReach: 0.27,
  climbSlope: 0.67,
  /** Slowest climb (m/s), so a crawling car still ends up on the kerb. */
  minClimbRate: 0.25,
  /** How fast (m/s) a wheel falls when it rolls off a kerb. */
  dropRate: 1.6,
  /** Speed scrubbed per metre of kerb climbed, per m/s of speed, per wheel. */
  scrubPerMetre: 0.08,
  /** Steps smaller than this (m) make no jolt. */
  eventStep: 0.03,
  /** Below this speed (m/s) crossing a step makes no jolt. */
  joltMinSpeed: 0.5,
  /** Integration substep (s) and the longest step accepted (s). */
  maxSubstep: 1 / 240,
  maxDt: 0.25,
  /** Safety limits on the pose (rad, m); never reached in normal driving. */
  maxTilt: 0.35,
  heightRange: [-0.4, 1.2] as const,
} as const;

const GRAVITY = 9.81;

/** One wheel's place on the body: metres ahead of the car's centre and to its right. */
export interface WheelPosition {
  readonly forward: number;
  readonly side: number;
}

/** The four wheels in the order front-left, front-right, rear-left, rear-right. */
export function wheelPositions(
  vehicle: { readonly wheelbase: number; readonly bodyWidth: number } = GameConfig.vehicle,
): readonly WheelPosition[] {
  // Axles centred on the body (the physics puts them 10 cm further back; too small to see, and
  // centred axles keep the springs level at rest).
  const a = vehicle.wheelbase / 2;
  const t = (vehicle.bodyWidth - SUSPENSION.trackInset) / 2;
  return [
    { forward: a, side: -t },
    { forward: a, side: t },
    { forward: -a, side: -t },
    { forward: -a, side: t },
  ];
}

/** The body's pose above the ground, plus what this step felt like. */
export interface SuspensionOutput {
  /** Height of the body above flat road (m): 0 on the road, about CURB_HEIGHT on a sidewalk. */
  readonly height: number;
  /** Nose-up angle (rad). */
  readonly pitch: number;
  /** Right-side-up angle (rad): left wheels on a kerb give a negative roll. */
  readonly roll: number;
  /** 0 to 1: how hard a wheel just met (or fell off) a step; for sounds and camera shake. */
  readonly jolt: number;
  /** Speed (m/s, >= 0) the tyres lost this step climbing a kerb face. Take it off |speed|. */
  readonly speedLoss: number;
}

const FLAT: SuspensionOutput = { height: 0, pitch: 0, roll: 0, jolt: 0, speedLoss: 0 };

/**
 * Fixed-step suspension: four tyre contacts under a sprung body with heave, pitch and roll.
 *
 * Each step every tyre samples the surface height under it (and just ahead of it, where a tyre
 * meets a kerb edge). A tyre climbs a higher step at a rate set by the speed, so at speed the
 * spring is compressed in a moment and hits the bump stop: a sharp kick, front axle first, rear
 * one wheelbase later. A tyre falling off a step drops more gently. The body settles at the
 * height of the surface; one side on a kerb tilts it. Deterministic, no Three.js.
 */
export class Suspension {
  private readonly wheels: readonly WheelPosition[];
  private readonly k: number;
  private readonly c: number;
  private readonly pitchInertia: number;
  private readonly rollInertia: number;

  private height = 0;
  private heightRate = 0;
  private pitch = 0;
  private pitchRate = 0;
  private roll = 0;
  private rollRate = 0;
  /** Effective ground height under each tyre (lags the surface while the tyre climbs or falls). */
  private readonly contact = [0, 0, 0, 0];
  /** True while a tyre is crossing a step (so each step gives one jolt). */
  private readonly crossing = [false, false, false, false];
  private last: SuspensionOutput = FLAT;

  constructor(wheels: readonly WheelPosition[] = wheelPositions()) {
    this.wheels = wheels;
    const omega = 2 * Math.PI * SUSPENSION.heaveHz;
    // Per-corner stiffness and damping, so the four together give the heave frequency and ratio.
    this.k = (omega * omega) / wheels.length;
    this.c = (2 * SUSPENSION.dampingRatio * omega) / wheels.length;
    this.pitchInertia = SUSPENSION.pitchGyration ** 2;
    this.rollInertia = SUSPENSION.rollGyration ** 2;
  }

  /** The latest output (flat until the first step). */
  get pose(): SuspensionOutput {
    return this.last;
  }

  /** Put the body at rest on the ground under the car (spawn, reset, teleport). */
  reset(state: VehicleState, heightAt: HeightFn): SuspensionOutput {
    const { fx, fz, rx, rz } = axes(state.heading);
    this.wheels.forEach((w, i) => {
      const h = heightAt(state.x + w.forward * fx + w.side * rx, state.z + w.forward * fz + w.side * rz);
      this.contact[i] = Number.isFinite(h) ? h : 0;
      this.crossing[i] = false;
    });
    this.settle();
    this.last = this.output(0, 0);
    return this.last;
  }

  /** Advance by `dt` seconds with the car at `state` (after its physics step). */
  step(state: VehicleState, dt: number, heightAt: HeightFn): SuspensionOutput {
    if (!(dt > 0)) return this.last;
    const s = SUSPENSION;
    dt = Math.min(dt, s.maxDt);
    const speed = Number.isFinite(state.speed) ? Math.abs(state.speed) : 0;
    const dir = Math.sign(state.speed) || 0;
    const { fx, fz, rx, rz } = axes(state.heading);

    let jolt = 0;
    let speedLoss = 0;
    let teleported = false;
    const contactRate = [0, 0, 0, 0];
    this.wheels.forEach((w, i) => {
      const wx = state.x + w.forward * fx + w.side * rx;
      const wz = state.z + w.forward * fz + w.side * rz;
      let target = heightAt(wx, wz);
      // The front of a rolling tyre touches a kerb edge before its axle is over it.
      if (dir !== 0) target = Math.max(target, heightAt(wx + dir * s.tyreReach * fx, wz + dir * s.tyreReach * fz));
      const before = this.contact[i] as number;
      if (!Number.isFinite(target)) target = before;
      const diff = target - before;
      let after = target;
      if (Math.abs(diff) > 1) {
        teleported = true;
      } else {
        if (diff > 0) {
          after = before + Math.min(diff, Math.max(speed * s.climbSlope, s.minClimbRate) * dt);
          speedLoss += (after - before) * s.scrubPerMetre * speed;
        } else if (diff < 0) {
          after = before - Math.min(-diff, s.dropRate * dt);
        }
      }
      // Larger jumps (over a metre) are a teleport: the tyre is put straight on the new ground.
      this.contact[i] = after;
      contactRate[i] = (after - before) / dt;

      if (!this.crossing[i] && Math.abs(diff) >= s.eventStep) {
        this.crossing[i] = true;
        if (speed >= s.joltMinSpeed && Math.abs(diff) <= 1) {
          const strength = Math.min(1, (Math.abs(diff) / CURB_HEIGHT) * Math.min(1, 0.15 + speed / 16));
          jolt = Math.max(jolt, diff > 0 ? strength : 0.6 * strength);
        }
      } else if (this.crossing[i] && Math.abs(target - after) < 0.005) {
        this.crossing[i] = false;
      }
    });

    // Integrate the body in small substeps; the contacts move linearly through the step.
    const n = Math.max(1, Math.ceil(dt / s.maxSubstep - 1e-9));
    const h = dt / n;
    const start = this.contact.map((e, i) => e - (contactRate[i] as number) * dt);
    if (!teleported) for (let k = 1; k <= n; k += 1) this.integrate(h, start, contactRate, k * h);

    if (
      teleported ||
      !(
        Number.isFinite(this.height) &&
        Number.isFinite(this.pitch) &&
        Number.isFinite(this.roll) &&
        Number.isFinite(this.heightRate) &&
        Number.isFinite(this.pitchRate) &&
        Number.isFinite(this.rollRate)
      )
    ) {
      this.settle();
    }
    this.last = this.output(jolt, Math.min(speed, speedLoss));
    return this.last;
  }

  private integrate(h: number, start: readonly number[], rate: readonly number[], t: number): void {
    const s = SUSPENSION;
    let force = 0;
    let pitchMoment = 0;
    let rollMoment = 0;
    this.wheels.forEach((w, i) => {
      const r = rate[i] as number;
      const ground = (start[i] as number) + r * t;
      const body = this.height + w.forward * this.pitch + w.side * this.roll;
      const bodyRate = this.heightRate + w.forward * this.pitchRate + w.side * this.rollRate;
      const squash = ground - body;
      const squashRate = r - bodyRate;
      let f = this.k * squash + this.c * digressive(squashRate);
      if (squash > s.bumpTravel) f += this.k * s.bumpStiffness * (squash - s.bumpTravel);
      // The static share (g / 4) holds the body up; a tyre cannot pull it down, so a wheel that
      // hangs below the body (off a kerb, or the body flying) pushes nothing.
      f = Math.max(f, -GRAVITY / this.wheels.length);
      force += f;
      pitchMoment += f * w.forward;
      rollMoment += f * w.side;
    });
    // Semi-implicit Euler: rates first, then positions (stable for these frequencies and h).
    this.heightRate += force * h;
    this.pitchRate += (pitchMoment / this.pitchInertia) * h;
    this.rollRate += (rollMoment / this.rollInertia) * h;
    this.height += this.heightRate * h;
    this.pitch += this.pitchRate * h;
    this.roll += this.rollRate * h;

    const [lo, hi] = s.heightRange;
    if (this.height < lo || this.height > hi) {
      this.height = Math.min(hi, Math.max(lo, this.height));
      this.heightRate = 0;
    }
    if (Math.abs(this.pitch) > s.maxTilt) {
      this.pitch = Math.sign(this.pitch) * s.maxTilt;
      this.pitchRate = 0;
    }
    if (Math.abs(this.roll) > s.maxTilt) {
      this.roll = Math.sign(this.roll) * s.maxTilt;
      this.rollRate = 0;
    }
  }

  /** Rest the body on the current contacts: the plane that best fits the four tyres. */
  private settle(): void {
    let sum = 0;
    let sumF = 0;
    let sumS = 0;
    let sumFF = 0;
    let sumSS = 0;
    this.wheels.forEach((w, i) => {
      const e = this.contact[i] as number;
      sum += e;
      sumF += e * w.forward;
      sumS += e * w.side;
      sumFF += w.forward * w.forward;
      sumSS += w.side * w.side;
    });
    this.height = sum / this.wheels.length;
    this.pitch = sumFF > 0 ? sumF / sumFF : 0;
    this.roll = sumSS > 0 ? sumS / sumSS : 0;
    this.heightRate = 0;
    this.pitchRate = 0;
    this.rollRate = 0;
  }

  private output(jolt: number, speedLoss: number): SuspensionOutput {
    return { height: this.height, pitch: this.pitch, roll: this.roll, jolt, speedLoss };
  }
}

/**
 * Damper speed after the blow-off valve: linear up to the knee, much softer above it, so a
 * sharp kerb edge does not fire the body into the air.
 */
function digressive(v: number): number {
  const { damperKnee, damperAboveKnee } = SUSPENSION;
  const a = Math.abs(v);
  return a <= damperKnee ? v : Math.sign(v) * (damperKnee + (a - damperKnee) * damperAboveKnee);
}

/** Forward (sin h, -cos h) and right (cos h, sin h) on the ground. */
function axes(heading: number): { fx: number; fz: number; rx: number; rz: number } {
  const sin = Math.sin(heading);
  const cos = Math.cos(heading);
  return { fx: sin, fz: -cos, rx: cos, rz: sin };
}
