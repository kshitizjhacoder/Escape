import { GameConfig } from "../core/GameConfig";
import type { VehicleState } from "../vehicle/VehiclePhysics";
import { impactResponse, type Obstacle, yawInertia } from "./AccidentImpact";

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
 * The car's body seen from above: a rectangle `bodyLength` × `bodyWidth` centred on the state's
 * position, corners included, so the rear and the corners hit things as a real car's do.
 */
interface Body {
  readonly x: number;
  readonly z: number;
  /** Forward (sin h, -cos h) and right (cos h, sin h). */
  readonly fx: number;
  readonly fz: number;
  readonly rx: number;
  readonly rz: number;
  readonly halfL: number;
  readonly halfW: number;
}

function bodyOf(x: number, z: number, heading: number, inset: number): Body {
  const { bodyLength, bodyWidth } = GameConfig.vehicle;
  return {
    x,
    z,
    fx: Math.sin(heading),
    fz: -Math.cos(heading),
    rx: Math.cos(heading),
    rz: Math.sin(heading),
    halfL: bodyLength / 2 - inset,
    halfW: bodyWidth / 2 - inset,
  };
}

/** The four corners of the car's body in world metres: front-left, front-right, rear-right, rear-left. */
export function bodyCorners(state: VehicleState): { x: number; z: number }[] {
  const b = bodyOf(state.x, state.z, state.heading, 0);
  return [
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
  ].map(([a = 0, s = 0]) => ({
    x: b.x + b.fx * a * b.halfL + b.rx * s * b.halfW,
    z: b.z + b.fz * a * b.halfL + b.rz * s * b.halfW,
  }));
}

/** A contact between the body and a collider: push direction, depth and the touching point. */
export interface BodyContact extends Contact {
  /** The touching point, world metres. */
  readonly px: number;
  readonly pz: number;
}

/** Which part of the car touched something. */
export type BodyPart = "front" | "rear" | "left" | "right";

/**
 * Length of the front and rear zones of the body, in metres: a touch this close to either end
 * (corners included) is a front or rear hit; anywhere else along the length is a side hit.
 */
export const END_ZONE = 0.6;

/** The part of the car at world point (px, pz). */
export function bodyPartAt(state: VehicleState, px: number, pz: number): BodyPart {
  const b = bodyOf(state.x, state.z, state.heading, 0);
  const dx = px - b.x;
  const dz = pz - b.z;
  const along = dx * b.fx + dz * b.fz;
  const across = dx * b.rx + dz * b.rz;
  if (Math.abs(along) >= b.halfL - END_ZONE) return along > 0 ? "front" : "rear";
  return across > 0 ? "right" : "left";
}

function rectCircleContact(b: Body, c: CircleCollider): BodyContact | null {
  const dx = c.x - b.x;
  const dz = c.z - b.z;
  const reach = Math.hypot(b.halfL, b.halfW) + c.r;
  if (dx * dx + dz * dz >= reach * reach) return null;
  // The circle's centre in the car's frame.
  const la = dx * b.fx + dz * b.fz;
  const ls = dx * b.rx + dz * b.rz;
  const ca = Math.min(b.halfL, Math.max(-b.halfL, la));
  const cs = Math.min(b.halfW, Math.max(-b.halfW, ls));
  const qa = la - ca;
  const qs = ls - cs;
  const d2 = qa * qa + qs * qs;
  if (d2 >= c.r * c.r) return null;
  if (d2 > 1e-12) {
    // Outside the body: push straight away from the circle's centre.
    const d = Math.sqrt(d2);
    const na = -qa / d;
    const ns = -qs / d;
    return {
      nx: b.fx * na + b.rx * ns,
      nz: b.fz * na + b.rz * ns,
      depth: c.r - d,
      px: b.x + b.fx * ca + b.rx * cs,
      pz: b.z + b.fz * ca + b.rz * cs,
    };
  }
  // The centre is inside the body: leave through the nearest side.
  const gapA = b.halfL - Math.abs(la);
  const gapS = b.halfW - Math.abs(ls);
  const sa = la < 0 ? -1 : 1;
  const ss = ls < 0 ? -1 : 1;
  if (gapA < gapS) return { nx: -b.fx * sa, nz: -b.fz * sa, depth: gapA + c.r, px: c.x, pz: c.z };
  return { nx: -b.rx * ss, nz: -b.rz * ss, depth: gapS + c.r, px: c.x, pz: c.z };
}

function rectBoxContact(b: Body, c: BoxCollider): BodyContact | null {
  // Half-extents of the car along world X and Z, for a quick miss.
  const ex = b.halfL * Math.abs(b.fx) + b.halfW * Math.abs(b.rx);
  const ez = b.halfL * Math.abs(b.fz) + b.halfW * Math.abs(b.rz);
  if (b.x + ex <= c.minX || b.x - ex >= c.maxX || b.z + ez <= c.minZ || b.z - ez >= c.maxZ) return null;

  const bx = (c.minX + c.maxX) / 2;
  const bz = (c.minZ + c.maxZ) / 2;
  const hx = (c.maxX - c.minX) / 2;
  const hz = (c.maxZ - c.minZ) / 2;
  // Separating axes: the box's (world X, Z) and the car's (forward, right). The axis with the
  // least overlap is the way out.
  let depth = Infinity;
  let nx = 0;
  let nz = 0;
  for (const [ux, uz] of [
    [1, 0],
    [0, 1],
    [b.fx, b.fz],
    [b.rx, b.rz],
  ] as const) {
    const carC = b.x * ux + b.z * uz;
    const carE = b.halfL * Math.abs(b.fx * ux + b.fz * uz) + b.halfW * Math.abs(b.rx * ux + b.rz * uz);
    const boxC = bx * ux + bz * uz;
    const boxE = hx * Math.abs(ux) + hz * Math.abs(uz);
    const overlap = carE + boxE - Math.abs(carC - boxC);
    if (overlap <= 0) return null;
    if (overlap < depth) {
      depth = overlap;
      const sign = carC >= boxC ? 1 : -1;
      nx = ux * sign;
      nz = uz * sign;
    }
  }

  // The touching point: car corners inside the box and box corners inside the car, weighted by
  // how deep each one is, so a square hit on a flat wall touches mid-bumper, not at a corner.
  const boxFar = bx * nx + bz * nz + hx * Math.abs(nx) + hz * Math.abs(nz);
  const carNear = b.x * nx + b.z * nz - (b.halfL * Math.abs(b.fx * nx + b.fz * nz) + b.halfW * Math.abs(b.rx * nx + b.rz * nz));
  let sum = 0;
  let px = 0;
  let pz = 0;
  for (const a of [-1, 1]) {
    for (const s of [-1, 1]) {
      const qx = b.x + b.fx * a * b.halfL + b.rx * s * b.halfW;
      const qz = b.z + b.fz * a * b.halfL + b.rz * s * b.halfW;
      if (qx > c.minX && qx < c.maxX && qz > c.minZ && qz < c.maxZ) {
        const w = boxFar - (qx * nx + qz * nz);
        if (w > 0) {
          sum += w;
          px += qx * w;
          pz += qz * w;
        }
      }
    }
  }
  for (const qx of [c.minX, c.maxX]) {
    for (const qz of [c.minZ, c.maxZ]) {
      const dx = qx - b.x;
      const dz = qz - b.z;
      if (Math.abs(dx * b.fx + dz * b.fz) < b.halfL && Math.abs(dx * b.rx + dz * b.rz) < b.halfW) {
        const w = qx * nx + qz * nz - carNear;
        if (w > 0) {
          sum += w;
          px += qx * w;
          pz += qz * w;
        }
      }
    }
  }
  if (sum > 1e-12) return { nx, nz, depth, px: px / sum, pz: pz / sum };
  // Edges crossing with no corner inside (a thin post through the body): the body point
  // nearest the box's centre.
  const dx = bx - b.x;
  const dz = bz - b.z;
  const la = Math.min(b.halfL, Math.max(-b.halfL, dx * b.fx + dz * b.fz));
  const ls = Math.min(b.halfW, Math.max(-b.halfW, dx * b.rx + dz * b.rz));
  return { nx, nz, depth, px: b.x + b.fx * la + b.rx * ls, pz: b.z + b.fz * la + b.rz * ls };
}

/**
 * Where the car's body (a rectangle, corners included) touches a collider, or null. `inset`
 * shrinks the body on every side (tests use it to ignore touches thinner than a millimetre).
 */
export function bodyContact(state: VehicleState, c: Collider, inset = 0): BodyContact | null {
  const b = bodyOf(state.x, state.z, state.heading, inset);
  return c.kind === "circle" ? rectCircleContact(b, c) : rectBoxContact(b, c);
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
  /** Which part of the car was hit (the deepest contact), or null. */
  readonly part: BodyPart | null;
  /** Where the car was touched (the deepest contact), world metres, or null. */
  readonly point: { readonly x: number; readonly z: number } | null;
}

const NO_HIT = { hit: false, impact: 0, damage: 0, what: null, knockedDown: null, part: null, point: null } as const;

/** Passes that may also turn the car to push it out; later passes only slide it, so they settle. */
const TURNING_PASSES = 2;
const MAX_PASSES = 8;
/** Largest turn of the body for one push-out, in radians. */
const MAX_PUSH_TURN = 0.05;

/**
 * Keep the car out of solid things. Pushes the body (a 4 m rectangle) out of every collider it
 * overlaps, then applies the crash rules (`AccidentImpact.ts`) for the deepest contact:
 * buildings and cars stop the car (a light scrape slides along), trees and posts slow it and
 * throw it aside, and a corner swung into something by the car's turn checks the turn.
 * A push at a corner also turns the body a little, the way a knock there would.
 * `wasTouching` is true when the car was already touching something last step, so a
 * continuing contact is not counted as a new crash. Pure: returns a new state.
 */
export function resolveCollisions(
  state: VehicleState,
  colliders: readonly Collider[],
  wasTouching = false,
): CollisionResult {
  if (colliders.length === 0) return { state, ...NO_HIT };

  const inertia = yawInertia();
  let x = state.x;
  let z = state.z;
  let heading = state.heading;
  let hit = false;
  // The deepest contact this step, used for the crash rules.
  let deepest = 0;
  let nx = 0;
  let nz = 0;
  let px = 0;
  let pz = 0;
  let what: Obstacle = "building";
  let struck: Collider | null = null;

  // A few passes, so pushing out of one thing into another (a corner) settles.
  // Most colliders are far away and rejected at once; the body is rebuilt only after a push.
  let body = bodyOf(x, z, heading, 0);
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    let moved = false;
    for (const c of colliders) {
      const contact = c.kind === "circle" ? rectCircleContact(body, c) : rectBoxContact(body, c);
      if (!contact) continue;
      const push = contact.depth + 1e-4;
      // Lever arm of the touching point for a push along n. Pushing at a corner shares the
      // correction between sliding and turning the body, as an impulse there would.
      const k = (contact.px - x) * contact.nz - (contact.pz - z) * contact.nx;
      let turn = 0;
      if (pass < TURNING_PASSES) {
        turn = (push * k) / inertia / (1 + (k * k) / inertia);
        turn = Math.max(-MAX_PUSH_TURN, Math.min(MAX_PUSH_TURN, turn));
      }
      const slideOut = push - turn * k;
      if (contact.depth > deepest) {
        deepest = contact.depth;
        nx = contact.nx;
        nz = contact.nz;
        px = contact.px;
        pz = contact.pz;
        what = c.what ?? "building";
        struck = c;
      }
      // The recorded touching point moves with the body, so it stays on the car.
      const dx = px - x;
      const dz = pz - z;
      x += contact.nx * slideOut;
      z += contact.nz * slideOut;
      heading += turn;
      // A turn by +t maps forward onto right: (dx, dz) -> (dx cos t - dz sin t, dx sin t + dz cos t).
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      px = x + dx * cos - dz * sin;
      pz = z + dx * sin + dz * cos;
      body = bodyOf(x, z, heading, 0);
      hit = true;
      moved = true;
    }
    if (!moved) break;
  }

  if (!hit) return { state, ...NO_HIT };

  const placed: VehicleState = { ...state, x, z, heading };
  const response = impactResponse(placed, nx, nz, what, !wasTouching, { x: px - x, z: pz - z });
  return {
    state: response.state,
    hit: true,
    impact: response.impact,
    damage: response.damage,
    what,
    knockedDown: response.breaks ? struck : null,
    part: bodyPartAt(placed, px, pz),
    point: { x: px, z: pz },
  };
}
