import * as THREE from "three";
import { verticalFovFor } from "../core/CameraFov";
import { GameConfig } from "../core/GameConfig";
import type { Collider } from "../physics/Collision";
import { lowPass } from "./CockpitMotion";
import type { VehicleState } from "./VehiclePhysics";

/** Shortest signed difference between two angles, in -π..π. */
function angleDiff(target: number, from: number): number {
  let d = (target - from) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Follow an angle with a first-order lag (frame-rate independent, stable at any frame time). */
function lowPassAngle(current: number, target: number, dt: number, rate: number): number {
  return current + angleDiff(target, current) * (1 - Math.exp(-dt * rate));
}

/** Does this collider block the view? Only buildings do; trees and lamp posts are see-through enough. */
function blocksView(c: Collider): boolean {
  return c.what === undefined || c.what === "building";
}

/**
 * How far (0 to 1) along the segment from (ax, az) to (bx, bz) the first solid building is,
 * grown by `margin`. 1 means nothing is in the way. Seen from above (2D).
 */
export function firstHit(ax: number, az: number, bx: number, bz: number, colliders: readonly Collider[], margin: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  let best = 1;
  const minX = Math.min(ax, bx) - margin;
  const maxX = Math.max(ax, bx) + margin;
  const minZ = Math.min(az, bz) - margin;
  const maxZ = Math.max(az, bz) + margin;
  for (const c of colliders) {
    if (!blocksView(c)) continue;
    if (c.kind === "box") {
      if (c.maxX + margin < minX || c.minX - margin > maxX || c.maxZ + margin < minZ || c.minZ - margin > maxZ) continue;
      // Slab test.
      let t0 = 0;
      let t1 = best;
      const slabs: [number, number, number, number][] = [
        [ax, dx, c.minX - margin, c.maxX + margin],
        [az, dz, c.minZ - margin, c.maxZ + margin],
      ];
      let miss = false;
      for (const [o, d, lo, hi] of slabs) {
        if (Math.abs(d) < 1e-9) {
          if (o < lo || o > hi) miss = true;
          continue;
        }
        let ta = (lo - o) / d;
        let tb = (hi - o) / d;
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta);
        t1 = Math.min(t1, tb);
        if (t0 > t1) miss = true;
      }
      // A box that already contains the car (t0 = 0) is ignored: the camera would collapse onto it.
      if (!miss && t0 > 0 && t0 < best) best = t0;
    } else {
      const r = c.r + margin;
      if (c.x + r < minX || c.x - r > maxX || c.z + r < minZ || c.z - r > maxZ) continue;
      const fx = ax - c.x;
      const fz = az - c.z;
      const a = dx * dx + dz * dz;
      const b = 2 * (fx * dx + fz * dz);
      const cc = fx * fx + fz * fz - r * r;
      const disc = b * b - 4 * a * cc;
      if (a < 1e-9 || disc < 0 || cc < 0) continue;
      const t = (-b - Math.sqrt(disc)) / (2 * a);
      if (t > 0 && t < best) best = t;
    }
  }
  return best;
}

/**
 * Third-person chase camera. It lives in the scene (not on the car), so it stays level while
 * the body rolls and pitches. It swings round behind the car with a lag, drops back a little
 * when the car speeds up and closes in when it brakes, moves out and widens its view with
 * speed, and pulls in when a building would block the view.
 */
export class ChaseCamera {
  private yawA = 0;
  private yawB = 0;
  private orbit = 0;
  private accel = 0;
  private previousSpeed: number | null = null;
  private height = 0;
  private reach = 1;
  private fresh = true;
  private readonly forward = new THREE.Vector3();
  private readonly target = new THREE.Vector3();

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  /** Current orbit angle around the car (C + A/D), in radians. Positive is to the right. */
  get currentOrbit(): number {
    return this.orbit;
  }

  /** Jump straight to the resting place behind the car next update (no swoop). */
  snap(): void {
    this.fresh = true;
  }

  /**
   * Move the camera for one rendered frame.
   * `bodyHeight` is the suspension's height (the body rides up kerbs); `colliders` are the
   * solid things near the car.
   */
  update(
    dt: number,
    state: VehicleState,
    steer: number,
    lookHeld: boolean,
    bodyHeight: number,
    colliders: readonly Collider[],
  ): void {
    const c = GameConfig.chaseCamera;
    const v = GameConfig.vehicle;
    const step = Math.max(0, Math.min(dt, GameConfig.maxFrameTime));
    if (this.fresh) {
      this.yawA = state.heading;
      this.yawB = state.heading;
      this.orbit = 0;
      this.accel = 0;
      this.previousSpeed = state.speed;
      this.height = bodyHeight;
      this.reach = 1;
    }

    if (step > 0 || this.fresh) {
      // Swing round behind the car in two stages, so the turn starts and ends softly.
      this.yawA = lowPassAngle(this.yawA, state.heading, step, c.yawRate);
      this.yawB = lowPassAngle(this.yawB, this.yawA, step, c.yawRate * 1.6);

      // C with A / D orbits round the car; let go and it swings back behind.
      if (lookHeld && steer !== 0) {
        this.orbit = angleDiff(this.orbit + steer * c.orbitRate * step, 0);
      } else if (!lookHeld) {
        this.orbit = lowPassAngle(this.orbit, 0, step, 3);
        if (Math.abs(this.orbit) < 1e-3) this.orbit = 0;
      }

      if (step > 0) {
        const raw = this.previousSpeed === null ? 0 : (state.speed - this.previousSpeed) / step;
        this.previousSpeed = state.speed;
        this.accel = lowPass(this.accel, raw, step, c.accelRate);
      }
      this.height = lowPass(this.height, bodyHeight, step, c.heightRate);
    }

    const speedFrac = Math.min(1, Math.abs(state.speed) / v.maxForwardSpeed);
    const accelShift = Math.max(-c.maxAccelShift, Math.min(c.maxAccelShift, this.accel * c.accelGain));
    const distance = c.distance + c.distanceAtSpeed * speedFrac + accelShift;
    const height = c.height + c.heightAtSpeed * speedFrac + this.height;

    const yaw = this.yawB + this.orbit;
    const fx = Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const wantX = state.x - fx * distance;
    const wantZ = state.z - fz * distance;

    // Pull in if a building is between the car and the camera; back out slowly when clear.
    const hit = firstHit(state.x, state.z, wantX, wantZ, colliders, c.wallMargin);
    const allowed = Math.max(c.minDistance / distance, hit);
    // In at once (the camera must never show the inside of a wall), out again slowly.
    if (this.fresh || allowed < this.reach) this.reach = allowed;
    else this.reach = lowPass(this.reach, allowed, step, c.backOutRate);
    const d = distance * this.reach;
    // Closer in, the camera rises a little less, so it keeps looking over the roof.
    const h = height - (1 - this.reach) * 0.6;

    this.camera.position.set(state.x - fx * d, h, state.z - fz * d);
    this.forward.set(Math.sin(state.heading), 0, -Math.cos(state.heading));
    this.target
      .set(state.x, c.lookHeight + this.height, state.z)
      .addScaledVector(this.forward, c.lookAhead * (0.5 + 0.5 * this.reach));
    this.camera.lookAt(this.target);

    const fov = verticalFovFor(this.camera.aspect) * c.fovScale + c.fovAtSpeed * speedFrac;
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.fresh = false;
  }
}
