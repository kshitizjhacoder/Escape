import { BLOCK, ROAD_HALF_WIDTH } from "./CityLayout";

/**
 * The edge of the city. Streets along Z run at x = k × BLOCK for k = -N to N, streets along X at
 * z = (k + ½) × BLOCK for k = -N to N - 1, so the outermost streets form a ring road. The border
 * wall stands just outside the ring road; nothing is built beyond it.
 */

/** How far the city reaches from the start in each direction, in km. */
export const CITY_REACH_KM = 1;
/** The same in whole blocks (N). */
export const CITY_HALF_BLOCKS = Math.max(6, Math.round((CITY_REACH_KM * 1000) / BLOCK));
/** From the middle of the ring road to the inner face of the wall: the road and a narrow verge. */
export const BORDER_VERGE = ROAD_HALF_WIDTH + 2;

/** Middle of the outermost streets. */
export const RING_X = CITY_HALF_BLOCKS * BLOCK;
export const RING_Z = (CITY_HALF_BLOCKS - 0.5) * BLOCK;
/** Inner face of the border wall: |x| <= WALL_X and |z| <= WALL_Z is inside. */
export const WALL_X = RING_X + BORDER_VERGE;
export const WALL_Z = RING_Z + BORDER_VERGE;

/** True inside the wall, at least `margin` metres from it. */
export function insideCity(x: number, z: number, margin = 0): boolean {
  return Math.abs(x) <= WALL_X - margin && Math.abs(z) <= WALL_Z - margin;
}

/** Metres to the nearest border wall (negative outside). */
export function distanceToBorder(x: number, z: number): number {
  return Math.min(WALL_X - Math.abs(x), WALL_Z - Math.abs(z));
}

/** True if block (bi, bj) is part of the city (inside the ring road). */
export function blockInCity(bi: number, bj: number): boolean {
  return bi >= -CITY_HALF_BLOCKS && bi < CITY_HALF_BLOCKS && Math.abs(bj) < CITY_HALF_BLOCKS;
}

/** True if the street along Z at x = k × BLOCK exists. */
export function streetAlongZ(k: number): boolean {
  return Math.abs(k) <= CITY_HALF_BLOCKS;
}

/** True if the street along X at z = (k + ½) × BLOCK exists. */
export function streetAlongX(k: number): boolean {
  return k >= -CITY_HALF_BLOCKS && k < CITY_HALF_BLOCKS;
}
