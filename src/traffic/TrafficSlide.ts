import { type Collider, circleContact } from "../physics/Collision";

/**
 * A civilian car that has been hit and no longer follows its lane: a flat slab that slides and
 * spins to a stop on its tyres, and stops at walls, trees and posts. Much cheaper than the real
 * vehicle step, and it works for a bus as well as for a small car.
 */

export interface SlidingBody {
  x: number;
  z: number;
  heading: number;
  /** Velocity of the middle over the ground, and turn rate (positive turns right). */
  vx: number;
  vz: number;
  spin: number;
}

const SLIDE = {
  /** Deceleration of the tyres along the car (its driver is on the brakes) and across it, m/s². */
  along: 5,
  across: 8.5,
  /** Turning is scrubbed off at a steady rate (rad/s²) and in proportion (per second). */
  turn: 1.6,
  turnShare: 1.4,
  /** Bounce off a wall, and rubbing along it as a share of the hit. */
  bounce: 0.15,
  rub: 0.3,
  /** Slower than this (m/s, rad/s) counts as standing. */
  restSpeed: 0.12,
  restSpin: 0.05,
} as const;

/** One step on the tyres. Returns false once the car stands still. */
export function slideStep(b: SlidingBody, dt: number): boolean {
  const fx = Math.sin(b.heading);
  const fz = -Math.cos(b.heading);
  let along = b.vx * fx + b.vz * fz;
  let across = -b.vx * fz + b.vz * fx;
  along -= Math.sign(along) * Math.min(Math.abs(along), SLIDE.along * dt);
  across -= Math.sign(across) * Math.min(Math.abs(across), SLIDE.across * dt);
  b.spin *= Math.exp(-SLIDE.turnShare * dt);
  b.spin -= Math.sign(b.spin) * Math.min(Math.abs(b.spin), SLIDE.turn * dt);
  b.vx = fx * along - fz * across;
  b.vz = fz * along + fx * across;
  if (Math.hypot(along, across) < SLIDE.restSpeed && Math.abs(b.spin) < SLIDE.restSpin) {
    b.vx = 0;
    b.vz = 0;
    b.spin = 0;
    return false;
  }
  b.x += b.vx * dt;
  b.z += b.vz * dt;
  b.heading += b.spin * dt;
  return true;
}

/**
 * Pushes the body out of everything solid and stops its motion into it. The body is a row of
 * circles as wide as the car. Returns the hardest hit in m/s.
 */
export function stopAtWalls(b: SlidingBody, length: number, width: number, colliders: readonly Collider[]): number {
  const r = width / 2;
  const reach = length / 2 - r;
  const circles = Math.max(2, Math.ceil(length / width) + 1);
  const inertia = (length * length + width * width) / 12;
  const outer = length / 2 + 0.5;
  let hardest = 0;
  for (const c of colliders) {
    if (c.kind === "circle") {
      if (Math.abs(b.x - c.x) > outer + c.r || Math.abs(b.z - c.z) > outer + c.r) continue;
    } else if (b.x + outer < c.minX || b.x - outer > c.maxX || b.z + outer < c.minZ || b.z - outer > c.maxZ) {
      continue;
    }
    for (let i = 0; i < circles; i += 1) {
      const at = -reach + (2 * reach * i) / (circles - 1);
      const ox = Math.sin(b.heading) * at;
      const oz = -Math.cos(b.heading) * at;
      const hit = circleContact(b.x + ox, b.z + oz, r, c);
      if (!hit) continue;
      b.x += hit.nx * hit.depth;
      b.z += hit.nz * hit.depth;
      // The touching point, and its speed into the wall.
      const px = ox - hit.nx * r;
      const pz = oz - hit.nz * r;
      const vx = b.vx - b.spin * pz;
      const vz = b.vz + b.spin * px;
      const into = -(vx * hit.nx + vz * hit.nz);
      if (into <= 0) continue;
      hardest = Math.max(hardest, into);
      const lever = px * hit.nz - pz * hit.nx;
      const j = ((1 + SLIDE.bounce) * into) / (1 + (lever * lever) / inertia);
      b.vx += hit.nx * j;
      b.vz += hit.nz * j;
      b.spin += (lever * j) / inertia;
      const slip = -b.vx * hit.nz + b.vz * hit.nx;
      const drag = -Math.sign(slip) * Math.min(Math.abs(slip), SLIDE.rub * j);
      b.vx -= hit.nz * drag;
      b.vz += hit.nx * drag;
    }
  }
  return hardest;
}
