import { GameConfig } from "../core/GameConfig";
import type { VehicleState } from "../vehicle/VehiclePhysics";
import { impactResponse, type Obstacle } from "./AccidentImpact";

/** A solid upright box seen from above (buildings, walls, pillars), in world metres. */
export interface BoxCollider {
  readonly kind: "box";
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  /** What it is, for the crash rules. Missing means a building. */
  readonly what?: Obstacle;
}

/** A solid upright cylinder seen from above (tree trunks, lamp posts, tanks, columns). */
export interface CircleCollider {
  readonly kind: "circle";
  readonly x: number;
  readonly z: number;
  readonly r: number;
  /** What it is, for the crash rules. Missing means a building (a column or a tank). */
  readonly what?: Obstacle;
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
  /** Speed into the obstacle at the moment of impact, in m/s (0 for a light touch). */
  readonly impact: number;
  /** Health lost in this step. */
  readonly damage: number;
  /** What was hit (the deepest contact), or null. */
  readonly what: Obstacle | null;
  /** The tree or post knocked down this step, for the world to remove; otherwise null. */
  readonly knockedDown: Collider | null;
}

const NO_HIT = { hit: false, impact: 0, damage: 0, what: null, knockedDown: null } as const;

/**
 * Keep the car out of solid things. Pushes the body out of every collider it overlaps, then
 * applies the crash rules (`AccidentImpact.ts`) for the deepest contact: buildings and cars
 * stop the car (a light scrape slides along), trees and posts slow it and throw it aside.
 * `wasTouching` is true when the car was already touching something last step, so a
 * continuing contact is not counted as a new crash. Pure: returns a new state.
 */
export function resolveCollisions(
  state: VehicleState,
  colliders: readonly Collider[],
  wasTouching = false,
): CollisionResult {
  if (colliders.length === 0) return { state, ...NO_HIT };

  let x = state.x;
  let z = state.z;
  let hit = false;
  // The strongest push direction this step, used for the speed change.
  let nx = 0;
  let nz = 0;
  let deepest = 0;
  let what: Obstacle = "building";
  let struck: Collider | null = null;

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
          what = c.what ?? "building";
          struck = c;
        }
      }
    }
    if (!moved) break;
  }

  if (!hit) return { state, ...NO_HIT };

  const response = impactResponse({ ...state, x, z }, nx, nz, what, !wasTouching);
  return {
    state: response.state,
    hit: true,
    impact: response.impact,
    damage: response.damage,
    what,
    knockedDown: response.breaks ? struck : null,
  };
}
