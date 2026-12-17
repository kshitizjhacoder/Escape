import { GameConfig } from "../core/GameConfig";
import type { VehicleState } from "../vehicle/VehiclePhysics";

/** A solid upright box seen from above (buildings, walls, pillars), in world metres. */
export interface BoxCollider {
  readonly kind: "box";
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** A solid upright cylinder seen from above (tree trunks, lamp posts, tanks, columns). */
export interface CircleCollider {
  readonly kind: "circle";
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

export type Collider = BoxCollider | CircleCollider;

/** Which way to push a circle out of a collider, and how far. */
export interface Contact {
  readonly nx: number;
  readonly nz: number;
  readonly depth: number;
}

/**
 * Parts lower than this are driven over (kerbs, steps, painted lines, forecourt slabs), and
 * parts that start higher than `SOLID_BOTTOM_MAX` are driven under (awnings, balconies, canopies).
 */
export const SOLID_MIN_HEIGHT = 0.3;
export const SOLID_BOTTOM_MAX = 1.4;

/** Where a circle of radius `r` at (cx, cz) touches a collider, or null if it does not. */
export function circleContact(cx: number, cz: number, r: number, c: Collider): Contact | null {
  if (c.kind === "circle") {
    const dx = cx - c.x;
    const dz = cz - c.z;
    const reach = r + c.r;
    const d2 = dx * dx + dz * dz;
    if (d2 >= reach * reach) return null;
    const d = Math.sqrt(d2);
    if (d < 1e-9) return { nx: 1, nz: 0, depth: reach };
    return { nx: dx / d, nz: dz / d, depth: reach - d };
  }

  const qx = Math.min(c.maxX, Math.max(c.minX, cx));
  const qz = Math.min(c.maxZ, Math.max(c.minZ, cz));
  const dx = cx - qx;
  const dz = cz - qz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return null;
  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    return { nx: dx / d, nz: dz / d, depth: r - d };
  }
  // The centre is inside the box: leave through the nearest side.
  const left = cx - c.minX;
  const right = c.maxX - cx;
  const back = cz - c.minZ;
  const front = c.maxZ - cz;
  const least = Math.min(left, right, back, front);
  if (least === left) return { nx: -1, nz: 0, depth: left + r };
  if (least === right) return { nx: 1, nz: 0, depth: right + r };
  if (least === back) return { nx: 0, nz: -1, depth: back + r };
  return { nx: 0, nz: 1, depth: front + r };
}

/**
 * The car's body seen from above, as three circles along its length (rear, middle, front).
 * Circles slide smoothly along walls and round corners, and are cheap to test.
 */
export function bodyCircles(state: VehicleState): { x: number; z: number; r: number }[] {
  const { bodyLength, bodyWidth } = GameConfig.vehicle;
  const r = bodyWidth / 2;
  const reach = bodyLength / 2 - r;
  // Heading 0 faces -Z; positive heading turns right (+X).
  const fx = Math.sin(state.heading);
  const fz = -Math.cos(state.heading);
  return [-reach, 0, reach].map((t) => ({ x: state.x + fx * t, z: state.z + fz * t, r }));
}

export interface CollisionResult {
  readonly state: VehicleState;
  /** True if the car touched anything this step. */
  readonly hit: boolean;
  /** Speed lost into the obstacle, in m/s (0 for a light touch). */
  readonly impact: number;
}

/** Head-on hits (more than this share of the speed goes into the obstacle) bounce the car back a little. */
const HEAD_ON = 0.75;
const BOUNCE = 0.2;

/**
 * Keep the car out of solid things. Pushes the body out of every collider it overlaps, then
 * changes the speed: a glancing hit keeps the part of the speed along the wall (the car slides),
 * a head-on hit stops the car and bounces it back slightly. Pure: returns a new state.
 */
export function resolveCollisions(state: VehicleState, colliders: readonly Collider[]): CollisionResult {
  if (colliders.length === 0) return { state, hit: false, impact: 0 };

  let x = state.x;
  let z = state.z;
  let hit = false;
  // The strongest push direction this step, used for the speed change.
  let nx = 0;
  let nz = 0;
  let deepest = 0;

  // A few passes, so pushing out of one thing into another (a corner) settles.
  for (let pass = 0; pass < 4; pass += 1) {
    let moved = false;
    for (const circle of bodyCircles({ ...state, x, z })) {
      let cx = circle.x;
      let cz = circle.z;
      for (const c of colliders) {
        const contact = circleContact(cx, cz, circle.r, c);
        if (!contact) continue;
        const push = contact.depth + 1e-4;
        x += contact.nx * push;
        z += contact.nz * push;
        cx += contact.nx * push;
        cz += contact.nz * push;
        hit = true;
        moved = true;
        if (contact.depth > deepest) {
          deepest = contact.depth;
          nx = contact.nx;
          nz = contact.nz;
        }
      }
    }
    if (!moved) break;
  }

  if (!hit) return { state, hit: false, impact: 0 };

  let speed = state.speed;
  let impact = 0;
  if (Math.abs(speed) > 0) {
    // Direction of travel (backwards when reversing).
    const sign = Math.sign(speed);
    const vx = Math.sin(state.heading) * sign;
    const vz = -Math.cos(state.heading) * sign;
    const into = -(vx * nx + vz * nz);
    if (into > 0) {
      impact = Math.abs(speed) * into;
      speed = into > HEAD_ON ? -speed * BOUNCE : speed * (1 - into);
    }
  }
  return { state: { ...state, x, z, speed }, hit: true, impact };
}
