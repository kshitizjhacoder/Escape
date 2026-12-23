import { BLOCK } from "../world/CityLayout";
import { streetAlongX, streetAlongZ } from "../world/CityLimits";
import { GameConfig } from "../core/GameConfig";

/**
 * The streets as rails for the civilian traffic. Junction (i, j) is at x = i × BLOCK,
 * z = (j + ½) × BLOCK. A link is one direction of one block of street: it leaves junction (i, j)
 * in direction `d` (0: -Z, 1: +X, 2: +Z, 3: -X, so the heading is d × π/2) and ends at the next
 * junction. `s` is the distance along it from the middle of the first junction.
 *
 * Between `BOX` and `BLOCK - BOX` a link is straight, `LANE` metres left of the centre line. A
 * turn is a quarter circle between the straight parts of two links. A car in a junction already
 * counts on the link it is going to, with `s` below `BOX`.
 */

/** Direction of travel. */
export type Direction = 0 | 1 | 2 | 3;
/** Turn at a junction: -1 left, 0 straight on, 1 right. */
export type Turn = -1 | 0 | 1;

/** Left-hand traffic: metres from the centre line to the middle of the lane. */
export const LANE = GameConfig.world.laneWidth / 2;
/** From the middle of a junction to where the turns begin and end. */
export const BOX = 9;
/** Where the noses of waiting cars stop, from the middle of the junction: behind the zebra. */
export const STOP_LINE = 9.6;

/** Forward unit vector of each direction; the right-hand one is that of direction d + 1. */
const FX = [0, 1, 0, -1] as const;
const FZ = [-1, 0, 1, 0] as const;

export const forwardX = (d: Direction): number => FX[d];
export const forwardZ = (d: Direction): number => FZ[d];
export const rightX = (d: Direction): number => FX[((d + 1) & 3) as Direction];
export const rightZ = (d: Direction): number => FZ[((d + 1) & 3) as Direction];
export const turned = (d: Direction, turn: Turn): Direction => ((d + turn + 4) & 3) as Direction;

export function turnRadius(turn: Turn): number {
  return turn === 0 ? Infinity : BOX + turn * LANE;
}

/** Length of the way through a junction, from `BOX` before its middle to `BOX` after it. */
export function turnLength(turn: Turn): number {
  return turn === 0 ? 2 * BOX : (turnRadius(turn) * Math.PI) / 2;
}

/** True if the junction is part of the city. */
export function junctionExists(i: number, j: number): boolean {
  return streetAlongZ(i) && streetAlongX(j);
}

/** True if a street leaves junction (i, j) in direction d (there is none beyond the ring road). */
export function linkExists(i: number, j: number, d: Direction): boolean {
  return junctionExists(i, j) && junctionExists(i + FX[d], j + FZ[d]);
}

const HALF_KEYS = 1 << 14;
/** One number for each junction and for each link. */
export const junctionKey = (i: number, j: number): number => (i + HALF_KEYS) * 2 * HALF_KEYS + (j + HALF_KEYS);
export const linkKey = (i: number, j: number, d: Direction): number => junctionKey(i, j) * 4 + d;

export interface MutablePoint {
  x: number;
  z: number;
}

/**
 * The point `s` metres along the rail of a link into `out`. `entry` is the turn it was entered
 * with and `exit` the one it will be left with, so `s` may reach back into the link before and on
 * into the next.
 */
export function railPoint(i: number, j: number, d: Direction, entry: Turn, exit: Turn, s: number, out: MutablePoint): void {
  const fx = FX[d];
  const fz = FZ[d];
  const rx = rightX(d);
  const rz = rightZ(d);
  // Along and across (positive right) from the middle of the first junction.
  let along = s;
  let across = -LANE;
  if (s < BOX && entry !== 0) {
    const radius = turnRadius(entry);
    const back = BOX - s;
    const angle = Math.min(back / radius, Math.PI / 2);
    along = BOX - radius * Math.sin(angle);
    across += entry * radius * (1 - Math.cos(angle));
    // Before the turn: straight on back, which is across this link.
    across += entry * Math.max(0, back - (radius * Math.PI) / 2);
  } else if (s > BLOCK - BOX && exit !== 0) {
    const radius = turnRadius(exit);
    const on = s - (BLOCK - BOX);
    const angle = Math.min(on / radius, Math.PI / 2);
    along = BLOCK - BOX + radius * Math.sin(angle);
    across += exit * radius * (1 - Math.cos(angle));
    across += exit * Math.max(0, on - (radius * Math.PI) / 2);
  }
  out.x = i * BLOCK + fx * along + rx * across;
  out.z = (j + 0.5) * BLOCK + fz * along + rz * across;
}

/** Two ways through a junction whose middles come closer than this cannot be driven at once. */
const CLEARANCE = 3.4;

const movement = (d: Direction, turn: Turn): number => d * 3 + turn + 1;

/** For each pair of ways through a junction: true if the cars would meet. */
const CONFLICTS: readonly boolean[] = (() => {
  const paths: MutablePoint[][] = [];
  for (let d = 0; d < 4; d += 1) {
    for (let turn = -1; turn <= 1; turn += 1) {
      const path: MutablePoint[] = [];
      const length = turnLength(turn as Turn);
      for (let u = 0; u <= length; u += 0.25) {
        const p = { x: 0, z: 0 };
        // The link that ends at junction (0, 0).
        railPoint(-FX[d as Direction], -FZ[d as Direction], d as Direction, 0, turn as Turn, BLOCK - BOX + u, p);
        path.push(p);
      }
      paths.push(path);
    }
  }
  const table: boolean[] = [];
  for (const a of paths) {
    for (const b of paths) {
      table.push(a.some((p) => b.some((q) => Math.hypot(p.x - q.x, p.z - q.z) < CLEARANCE)));
    }
  }
  return table;
})();

/** Can cars coming in directions `a` and `b` and turning like this not cross the junction together? */
export function conflicting(a: Direction, turnA: Turn, b: Direction, turnB: Turn): boolean {
  return CONFLICTS[movement(a, turnA) * 12 + movement(b, turnB)] as boolean;
}
