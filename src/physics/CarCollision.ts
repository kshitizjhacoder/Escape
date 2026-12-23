import { GameConfig } from "../core/GameConfig";
import { rearAxleOffset, type VehicleState } from "../vehicle/VehiclePhysics";
import { yawInertia } from "./AccidentImpact";
import { bodyCorners, type BodyPart, bodyPartAt } from "./Collision";

/**
 * Two moving cars hitting each other. Unlike a wall, a car gives way: the hit is shared as
 * momentum, so a ram from behind shoves the front car on and slows the rammer, and a knock at a
 * corner spins the car it lands on.
 */

/** How bouncy a car-to-car hit is: 0 sticks together, 1 bounces fully. */
const RESTITUTION = 0.2;
/** Paint-on-paint friction along the contact, as a share of the hit. */
const FRICTION = 0.25;
/** Largest spin a single hit can leave, in rad/s. */
const MAX_SPIN = 2.6;

export interface CarHit {
  readonly a: VehicleState;
  readonly b: VehicleState;
  /** Closing speed at the touching point in m/s (0 if they are already moving apart). */
  readonly impact: number;
  /** Which part of each car was hit. */
  readonly partA: BodyPart;
  readonly partB: BodyPart;
}

interface Vec {
  readonly x: number;
  readonly z: number;
}

const dot = (p: Vec, q: Vec): number => p.x * q.x + p.z * q.z;
const forwardOf = (s: VehicleState): Vec => ({ x: Math.sin(s.heading), z: -Math.cos(s.heading) });
const rightOf = (s: VehicleState): Vec => ({ x: Math.cos(s.heading), z: Math.sin(s.heading) });

/**
 * The velocity of the car's centre over the ground, in world axes. `speed` and `slide` are the
 * velocity of the point the body turns about (`pivot`); the centre's differs by the turn.
 */
export function velocityOf(s: VehicleState): Vec {
  const f = forwardOf(s);
  const r = rightOf(s);
  const slide = (s.slide ?? 0) - (s.yawRate ?? 0) * (s.pivot ?? rearAxleOffset());
  return { x: f.x * s.speed + r.x * slide, z: f.z * s.speed + r.z * slide };
}

/** How far the car's body reaches from its centre along the unit direction `n`. */
function reachAlong(s: VehicleState, n: Vec): number {
  const { bodyLength, bodyWidth } = GameConfig.vehicle;
  return (Math.abs(dot(forwardOf(s), n)) * bodyLength + Math.abs(dot(rightOf(s), n)) * bodyWidth) / 2;
}

function isInside(p: Vec, s: VehicleState): boolean {
  const { bodyLength, bodyWidth } = GameConfig.vehicle;
  const d = { x: p.x - s.x, z: p.z - s.z };
  return Math.abs(dot(d, forwardOf(s))) <= bodyLength / 2 && Math.abs(dot(d, rightOf(s))) <= bodyWidth / 2;
}

/** `state` after an impulse `j` (per unit mass) at offset `at` from its centre, moved by `push`. */
function knocked(state: VehicleState, j: Vec, at: Vec, push: Vec): VehicleState {
  const v = velocityOf(state);
  const next = { x: v.x + j.x, z: v.z + j.z };
  const spinBefore = state.spin ?? 0;
  const spin = Math.max(-MAX_SPIN, Math.min(MAX_SPIN, spinBefore + (at.x * j.z - at.z * j.x) / yawInertia()));
  const yawRate = (state.yawRate ?? 0) + spin - spinBefore;
  return {
    ...state,
    x: state.x + push.x,
    z: state.z + push.z,
    speed: dot(next, forwardOf(state)),
    // Back to the pivot's velocity, so the next step really moves the centre at `next`.
    slide: dot(next, rightOf(state)) + yawRate * (state.pivot ?? rearAxleOffset()),
    yawRate,
    spin,
  };
}

/**
 * Separate two overlapping cars and share the hit between them. Returns null if they do not
 * touch. `massB` is B's mass compared with A's.
 */
export function collideCars(a: VehicleState, b: VehicleState, massB = 1): CarHit | null {
  const between = { x: a.x - b.x, z: a.z - b.z };
  if (dot(between, between) > GameConfig.vehicle.bodyLength ** 2 + GameConfig.vehicle.bodyWidth ** 2) return null;

  // Separating axes: the two axes of each car. The least overlap is the way out.
  let depth = Infinity;
  let n: Vec = { x: 1, z: 0 };
  for (const axis of [forwardOf(a), rightOf(a), forwardOf(b), rightOf(b)]) {
    const distance = dot(between, axis);
    const overlap = reachAlong(a, axis) + reachAlong(b, axis) - Math.abs(distance);
    if (overlap <= 0) return null;
    if (overlap < depth) {
      depth = overlap;
      // From B towards A.
      n = distance >= 0 ? axis : { x: -axis.x, z: -axis.z };
    }
  }

  // Touching point: the middle of the corners inside the other car, or halfway between them.
  const inside = [
    ...bodyCorners(a).filter((p) => isInside(p, b)),
    ...bodyCorners(b).filter((p) => isInside(p, a)),
  ];
  const point =
    inside.length > 0
      ? {
          x: inside.reduce((sum, p) => sum + p.x, 0) / inside.length,
          z: inside.reduce((sum, p) => sum + p.z, 0) / inside.length,
        }
      : { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const atA = { x: point.x - a.x, z: point.z - a.z };
  const atB = { x: point.x - b.x, z: point.z - b.z };

  // Speed of A's touching point relative to B's.
  const va = velocityOf(a);
  const vb = velocityOf(b);
  const wa = a.yawRate ?? 0;
  const wb = b.yawRate ?? 0;
  const relative = {
    x: va.x - wa * atA.z - (vb.x - wb * atB.z),
    z: va.z + wa * atA.x - (vb.z + wb * atB.x),
  };
  const closing = -dot(relative, n);

  const inertia = yawInertia();
  let j: Vec = { x: 0, z: 0 };
  if (closing > 0) {
    const leverA = atA.x * n.z - atA.z * n.x;
    const leverB = atB.x * n.z - atB.z * n.x;
    const give = 1 + 1 / massB + leverA ** 2 / inertia + leverB ** 2 / (inertia * massB);
    const jn = ((1 + RESTITUTION) * closing) / give;
    // Rubbing along each other: a drag against the sliding, never more than would stop it.
    const t = { x: -n.z, z: n.x };
    const rub = dot(relative, t);
    const jt = -Math.sign(rub) * Math.min(FRICTION * jn, Math.abs(rub) / give);
    j = { x: n.x * jn + t.x * jt, z: n.z * jn + t.z * jt };
  }
  const shareA = massB / (1 + massB);
  return {
    a: knocked(a, j, atA, { x: n.x * depth * shareA, z: n.z * depth * shareA }),
    b: knocked(b, { x: -j.x / massB, z: -j.z / massB }, atB, {
      x: -n.x * depth * (1 - shareA),
      z: -n.z * depth * (1 - shareA),
    }),
    impact: Math.max(0, closing),
    partA: bodyPartAt(a, point.x, point.z),
    partB: bodyPartAt(b, point.x, point.z),
  };
}
