import { GameConfig } from "../core/GameConfig";
import { velocityOf } from "../physics/CarCollision";
import type { Collider } from "../physics/Collision";
import { rearAxleOffset, type VehicleState } from "../vehicle/VehiclePhysics";
import { BLOCK, blockCentre, blockOf, ROAD_HALF_WIDTH, SIDEWALK } from "../world/CityLayout";

/**
 * How a police car decides where to drive: routes along the street grid, lines of sight past
 * buildings, and steering. Pure functions; `PoliceSquad` holds the state and runs the physics.
 */

export interface Point {
  readonly x: number;
  readonly z: number;
}

/** Centre of the left lane, measured from the middle of the street. */
export const LANE_OFFSET = GameConfig.world.laneWidth / 2;
/** Within this of a street's centre line (road and sidewalk) nothing but posts and trees stands. */
const STREET_HALF = ROAD_HALF_WIDTH + SIDEWALK;

export const ROUTE = {
  /** Extra metres a 90° turn and a full turn-round count as when comparing routes. */
  turnCost: 12,
  reverseCost: 45,
  /** Closer than this to a junction, the car may leave it by any street at the same cost (m). */
  atJunction: 9,
  /** Speed through a 90° corner (m/s), and the braking planned before it (m/s²). */
  cornerSpeed: 10.5,
  cornerBraking: 9,
  /** Pure pursuit looks this far ahead: base + seconds × speed, within the limits (m). */
  lookBase: 4,
  lookTime: 0.45,
  lookMin: 6,
  lookMax: 19,
  /** Sideways acceleration steering is planned for (m/s²; the tyres hold 9 on asphalt). */
  planLateral: 7.5,
  /** Never slowed below this for a bend alone (m/s). */
  minBendSpeed: 5.5,
} as const;

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.z - b.z);
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The nearest street along Z (its x) and along X (its z). */
const streetX = (x: number): number => Math.round(x / BLOCK) * BLOCK;
const streetZ = (z: number): number => (Math.round(z / BLOCK - 0.5) + 0.5) * BLOCK;

/** True on a street or its sidewalks, where the car can follow the grid straight away. */
export function inStreet(p: Point): boolean {
  return Math.abs(p.x - streetX(p.x)) <= STREET_HALF || Math.abs(p.z - streetZ(p.z)) <= STREET_HALF;
}

const isBuilding = (c: Collider): boolean => c.what === undefined || c.what === "building";

/** True if the straight line from a to b keeps `margin` metres clear of every building. */
export function clearLine(a: Point, b: Point, colliders: readonly Collider[], margin: number): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const length2 = dx * dx + dz * dz;
  for (const c of colliders) {
    if (!isBuilding(c)) continue;
    if (c.kind === "circle") {
      const t = length2 > 0 ? clamp(((c.x - a.x) * dx + (c.z - a.z) * dz) / length2, 0, 1) : 0;
      if (Math.hypot(a.x + dx * t - c.x, a.z + dz * t - c.z) < c.r + margin) return false;
      continue;
    }
    // Slab test against the box grown by the margin.
    let t0 = 0;
    let t1 = 1;
    let misses = false;
    for (const [p, d, lo, hi] of [
      [a.x, dx, c.minX - margin, c.maxX + margin],
      [a.z, dz, c.minZ - margin, c.maxZ + margin],
    ] as const) {
      if (Math.abs(d) < 1e-9) {
        if (p <= lo || p >= hi) misses = true;
      } else {
        const u = (lo - p) / d;
        const v = (hi - p) / d;
        t0 = Math.max(t0, Math.min(u, v));
        t1 = Math.min(t1, Math.max(u, v));
      }
      if (misses || t0 >= t1) {
        misses = true;
        break;
      }
    }
    if (!misses) return false;
  }
  return true;
}

/**
 * The nearest street point (weighted by how far it is from `towards`) that a car inside a block
 * can drive straight to, or null if buildings close every way tried.
 */
export function roadAccess(from: Point, towards: Point, colliders: readonly Collider[], margin: number): Point | null {
  const { bi, bj } = blockOf(from.x, from.z);
  const c = blockCentre(bi, bj);
  const half = BLOCK / 2;
  const options: { p: Point; cost: number }[] = [];
  const add = (x: number, z: number): void => {
    const p = { x, z };
    options.push({ p, cost: distance(from, p) + 0.5 * distance(p, towards) });
  };
  for (let along = -40; along <= 40; along += 8) {
    add(c.x - half, c.z + along);
    add(c.x + half, c.z + along);
    add(c.x + along, c.z - half);
    add(c.x + along, c.z + half);
  }
  options.sort((a, b) => a.cost - b.cost);
  return options.find((o) => clearLine(from, o.p, colliders, margin))?.p ?? null;
}

/** A place on the street grid: the point on the centre line and which way that street runs. */
interface OnStreet {
  readonly p: Point;
  readonly axis: "x" | "z";
}

/** The street a car is on; in a junction, the one it points along. */
function snapToStreet(p: Point, heading?: number): OnStreet {
  const sx = streetX(p.x);
  const sz = streetZ(p.z);
  const offX = Math.abs(p.x - sx);
  const offZ = Math.abs(p.z - sz);
  let alongZ = offX <= offZ;
  if (heading !== undefined && offX <= ROAD_HALF_WIDTH && offZ <= ROAD_HALF_WIDTH) {
    alongZ = Math.abs(Math.cos(heading)) >= Math.abs(Math.sin(heading));
  }
  return alongZ ? { p: { x: sx, z: p.z }, axis: "z" } : { p: { x: p.x, z: sz }, axis: "x" };
}

/** The junctions at both ends of the street section the point is on. */
function junctionsOf(s: OnStreet): Point[] {
  if (s.axis === "z") {
    const low = (Math.floor(s.p.z / BLOCK - 0.5) + 0.5) * BLOCK;
    return [
      { x: s.p.x, z: low },
      { x: s.p.x, z: low + BLOCK },
    ];
  }
  const low = Math.floor(s.p.x / BLOCK) * BLOCK;
  return [
    { x: low, z: s.p.z },
    { x: low + BLOCK, z: s.p.z },
  ];
}

/** Drops repeated points and points in the middle of a straight run. */
function tidy(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && distance(last, p) < 0.5) continue;
    const before = out[out.length - 2];
    if (before && last) {
      const ax = last.x - before.x;
      const az = last.z - before.z;
      const bx = p.x - last.x;
      const bz = p.z - last.z;
      if (Math.abs(ax * bz - az * bx) < 1e-6 * (1 + distance(before, last) * distance(last, p)) && ax * bx + az * bz > 0) {
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

/** Length of a route in metres, plus what its turns cost, starting from `heading`. */
function routeCost(points: readonly Point[], heading: number): number {
  let cost = 0;
  let dx = Math.sin(heading);
  let dz = -Math.cos(heading);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    const length = distance(a, b);
    cost += length;
    // A short first hop to the middle of a junction says nothing about the way out of it.
    if (length < 1e-6 || (i === 1 && length < ROUTE.atJunction && points.length > 2)) continue;
    const ux = (b.x - a.x) / length;
    const uz = (b.z - a.z) / length;
    const cos = ux * dx + uz * dz;
    cost += cos >= 0 ? (1 - cos) * ROUTE.turnCost : ROUTE.turnCost - cos * (ROUTE.reverseCost - ROUTE.turnCost);
    dx = ux;
    dz = uz;
  }
  return cost;
}

/** Moves a centre-line route into the left lane, keeping its corners square. */
function intoLane(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  /** The lane's offset for the leg from point i to i + 1. */
  const offsetOf = (i: number): Point | null => {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) return null;
    const length = distance(a, b);
    // Left of the travel direction (dx, dz) is (dz, -dx).
    return { x: ((b.z - a.z) / length) * LANE_OFFSET, z: (-(b.x - a.x) / length) * LANE_OFFSET };
  };
  points.forEach((p, i) => {
    const into = i > 0 ? offsetOf(i - 1) : null;
    const from = offsetOf(i);
    if (into && from && into.x * from.x + into.z * from.z < -1e-6) {
      // Doubling back: cross to the other lane.
      out.push({ x: p.x + into.x, z: p.z + into.z }, { x: p.x + from.x, z: p.z + from.z });
      return;
    }
    // Legs run along the axes, so one offset moves x and the other z (or both are the same).
    const same = into && from && Math.abs(into.x - from.x) < 1e-6 && Math.abs(into.z - from.z) < 1e-6;
    out.push({
      x: p.x + (into?.x ?? 0) + (same ? 0 : (from?.x ?? 0)),
      z: p.z + (into?.z ?? 0) + (same ? 0 : (from?.z ?? 0)),
    });
  });
  return out;
}

/**
 * The best way along the streets from a car at `from`, facing `heading`, to `to` (both on or
 * beside a street): along the own street to a junction, then an L over the grid, then along the
 * goal's street. Turning round costs extra. The result is in the left lane and never crosses a block.
 */
export function planRoute(from: Point, heading: number, to: Point): Point[] {
  const start = snapToStreet(from, heading);
  const goal = snapToStreet(to);
  let best: Point[] = [];
  let bestCost = Infinity;
  const consider = (points: readonly Point[]): void => {
    const route = tidy(points);
    const cost = routeCost(route, heading);
    if (cost < bestCost) {
      best = route;
      bestCost = cost;
    }
  };
  const sameStreet =
    start.axis === goal.axis && Math.abs(start.axis === "z" ? start.p.x - goal.p.x : start.p.z - goal.p.z) < 1;
  if (sameStreet) consider([start.p, goal.p]);
  for (const a of junctionsOf(start)) {
    for (const b of junctionsOf(goal)) {
      consider([start.p, a, { x: a.x, z: b.z }, b, goal.p]);
      consider([start.p, a, { x: b.x, z: a.z }, b, goal.p]);
    }
  }
  return best.length > 1 ? intoLane(best) : [start.p, goal.p];
}

/** Where to steer on a path, and how fast its next corner lets the car go. */
export interface PathGuide {
  readonly aim: Point;
  readonly speedLimit: number;
}

/** Follows `path`: the point a speed-dependent distance ahead, and braking for its corners. */
export function followPath(state: VehicleState, path: readonly Point[]): PathGuide {
  const first = path[0] ?? state;
  let bestD = Infinity;
  let segment = 0;
  let at: Point = first;
  for (let i = 0; i + 1 < path.length; i += 1) {
    const a = path[i] as Point;
    const b = path[i + 1] as Point;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? clamp(((state.x - a.x) * dx + (state.z - a.z) * dz) / l2, 0, 1) : 0;
    const p = { x: a.x + dx * t, z: a.z + dz * t };
    const d = distance(p, state);
    if (d < bestD - 1e-6) {
      bestD = d;
      segment = i;
      at = p;
    }
  }

  let left = clamp(ROUTE.lookBase + ROUTE.lookTime * Math.abs(state.speed), ROUTE.lookMin, ROUTE.lookMax);
  let aim: Point | null = null;
  let speedLimit = Infinity;
  let travelled = 0;
  let from = at;
  for (let i = segment + 1; i < path.length; i += 1) {
    const to = path[i] as Point;
    const length = distance(from, to);
    if (!aim && length >= left && length > 0) {
      const t = left / length;
      aim = { x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t };
    }
    left -= length;
    travelled += length;
    const next = path[i + 1];
    if (next) {
      const a = path[i - 1] as Point;
      const la = distance(a, to);
      const lb = distance(to, next);
      if (la > 0 && lb > 0) {
        const cos = clamp(((to.x - a.x) * (next.x - to.x) + (to.z - a.z) * (next.z - to.z)) / (la * lb), -1, 1);
        const turn = Math.acos(cos);
        if (turn > 0.2) {
          // A gentler bend allows more speed, roughly as one over the root of its angle.
          const corner = ROUTE.cornerSpeed * Math.sqrt(Math.PI / 2 / turn);
          speedLimit = Math.min(speedLimit, Math.sqrt(corner ** 2 + 2 * ROUTE.cornerBraking * Math.max(0, travelled - 6)));
        }
      }
    }
    from = to;
  }
  return { aim: aim ?? path[path.length - 1] ?? first, speedLimit };
}

export interface Steering {
  /** Wheel position, -1 to 1. */
  readonly steer: number;
  /** Speed at which the tyres can still hold the bend to the aim point. */
  readonly speedLimit: number;
  /** The aim point is inside the car's tightest circle or behind it. */
  readonly outOfReach: boolean;
  /** Angle from the car's nose to the aim point (positive to the right). */
  readonly bearing: number;
}

/** Pure pursuit: turn the front wheels so the rear axle's arc runs through `aim`. */
export function steerTo(state: VehicleState, aim: Point): Steering {
  const { wheelbase, maxSteerAngle, steerSpeedFalloff } = GameConfig.vehicle;
  const rear = rearAxleOffset();
  const fx = Math.sin(state.heading);
  const fz = -Math.cos(state.heading);
  const dx = aim.x - (state.x + fx * rear);
  const dz = aim.z - (state.z + fz * rear);
  const along = dx * fx + dz * fz;
  const side = -dx * fz + dz * fx;
  const bearing = Math.atan2(side, along);
  const curve = (2 * side) / Math.max(1, dx * dx + dz * dz);
  const tightest = Math.tan(maxSteerAngle) / wheelbase;
  const outOfReach = along <= 0 || Math.abs(curve) > tightest;
  const speedLimit = Math.max(ROUTE.minBendSpeed, Math.sqrt(ROUTE.planLateral / Math.max(1e-4, Math.abs(curve))));
  if (along <= 0) return { steer: side >= 0 ? 1 : -1, speedLimit: ROUTE.minBendSpeed + 1.5, outOfReach, bearing };
  const angle = Math.atan(curve * wheelbase);
  const steer = (angle * (1 + Math.abs(state.speed) * steerSpeedFalloff)) / maxSteerAngle;
  return { steer: clamp(steer, -1, 1), speedLimit, outOfReach, bearing };
}

/** Where a car leaving `from` at `speed` meets the target if it keeps its course (at most `maxTime` ahead). */
export function interceptPoint(from: Point, speed: number, target: VehicleState, maxTime: number): Point {
  const v = velocityOf(target);
  let t = 0;
  // Three rounds of "how long to get there" settle well inside a car's length.
  for (let i = 0; i < 3; i += 1) {
    t = Math.min(maxTime, distance(from, { x: target.x + v.x * t, z: target.z + v.z * t }) / Math.max(speed, 5));
  }
  return { x: target.x + v.x * t, z: target.z + v.z * t };
}
