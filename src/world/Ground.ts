import type { Zone } from "./BuildingDesigns";
import {
  blockCentre,
  blockOf,
  CURB_HEIGHT,
  isOnRoad,
  isPark,
  LOT_GROUND,
  LOT_HALF,
  ROAD_HALF_WIDTH,
  SIDEWALK,
  zoneOf,
} from "./CityLayout";
import { RING_X, RING_Z } from "./CityLimits";

/**
 * What the tyres are on. Drawn and driven the same way:
 * - `asphalt`: the streets.
 * - `sidewalk`: paving: sidewalks, park paths, and the paved yards of commercial and industrial blocks.
 * - `grass`: lawns of residential blocks and parks, and the grass verges on their sidewalks.
 */
export type Ground = "asphalt" | "sidewalk" | "grass";
export const GROUNDS: readonly Ground[] = ["asphalt", "sidewalk", "grass"];

/**
 * Grass verge on the sidewalks of green blocks, measured outwards from the lot edge: a paved
 * footpath next to the lots, then the verge (with the street trees and lamps on it), then a
 * paved kerb stone along the road.
 */
export const VERGE_INNER = 1.3;
export const VERGE_OUTER = SIDEWALK - 0.35;
/** The verge stops this far along each side from the block centre, leaving the corners paved for crossing. */
export const VERGE_END = LOT_HALF - 2;
/** The verge stands this much above the sidewalk (no depth fighting with the paving under it). */
export const VERGE_HEIGHT = 0.04;
/** Half the width of the two paths that cross a park through its middle. */
export const PARK_PATH_HALF = 1.5;
/** One grass texture tile covers this many metres. */
export const GRASS_TILE = 2.5;

/** True for blocks with lawns and verges: residential districts and parks. */
export function isGreen(zone: Zone, park: boolean): boolean {
  return park || zone === "residential";
}

/** True if the block has lawns and grass verges. Cheap: no layout is planned. */
export function isGreenBlock(seed: number, bi: number, bj: number): boolean {
  return isGreen(zoneOf(seed, bi, bj), isPark(seed, bi, bj));
}

/**
 * What the ground is at world point (x, z) in the city with this seed. Pure and cheap: call it
 * every frame for the car. It matches what `CityWorld` draws (a building's footprint reports
 * the ground under it, but the car cannot get there).
 *
 * This is the street plan without its edge, as if the city never ended; `cityGroundAt` is the
 * same with the border.
 */
export function groundAt(seed: number, x: number, z: number): Ground {
  if (isOnRoad(x, z)) return "asphalt";
  const { bi, bj } = blockOf(x, z);
  if (!isGreenBlock(seed, bi, bj)) return "sidewalk";
  const c = blockCentre(bi, bj);
  const ax = Math.abs(x - c.x);
  const az = Math.abs(z - c.z);
  if (ax > LOT_HALF || az > LOT_HALF) {
    // On the sidewalk ring. Corners are paved.
    if (ax > LOT_HALF && az > LOT_HALF) return "sidewalk";
    const out = Math.max(ax, az) - LOT_HALF;
    const along = Math.min(ax, az);
    return out >= VERGE_INNER && out <= VERGE_OUTER && along <= VERGE_END ? "grass" : "sidewalk";
  }
  if (isPark(seed, bi, bj) && Math.min(ax, az) <= PARK_PATH_HALF) return "sidewalk";
  return "grass";
}

/** Park paths are gravel laid this thick on the lawn (as `CityWorld` draws them). */
export const PARK_PATH_RISE = 0.02;

/**
 * Height of the surface the tyres stand on at world point (x, z), in metres, matching what
 * `CityWorld` draws: the street is 0; the sidewalk ring (and its kerb stone) is CURB_HEIGHT; a
 * grass verge on it stands VERGE_HEIGHT higher; the ground inside a block (lawn, paved yard) is
 * LOT_GROUND, a little below the sidewalk; park paths are PARK_PATH_RISE above the lawn.
 * Pure and cheap, like `groundAt` (buildings are not included: the car cannot get on them).
 */
export function heightAt(seed: number, x: number, z: number): number {
  if (isOnRoad(x, z)) return 0;
  const { bi, bj } = blockOf(x, z);
  const c = blockCentre(bi, bj);
  const ax = Math.abs(x - c.x);
  const az = Math.abs(z - c.z);
  if (ax > LOT_HALF || az > LOT_HALF) {
    return groundAt(seed, x, z) === "grass" ? CURB_HEIGHT + VERGE_HEIGHT : CURB_HEIGHT;
  }
  if (isPark(seed, bi, bj) && Math.min(ax, az) <= PARK_PATH_HALF) return LOT_GROUND + PARK_PATH_RISE;
  return LOT_GROUND;
}

/** Width of the kerb stone along the outside of the ring road (the grass verge starts behind it). */
export const RING_KERB = 0.35;

/** How far outside the ring road's outer kerb (x, z) is, in metres; 0 or less on it and in the city. */
function beyondRing(x: number, z: number): number {
  return Math.max(Math.abs(x) - RING_X, Math.abs(z) - RING_Z) - ROAD_HALF_WIDTH;
}

/** `groundAt` with the edge of the city: outside the ring road there is a kerb stone, then only grass. */
export function cityGroundAt(seed: number, x: number, z: number): Ground {
  const out = beyondRing(x, z);
  if (out <= 0) return groundAt(seed, x, z);
  return out <= RING_KERB ? "sidewalk" : "grass";
}

/** `heightAt` with the edge of the city: the kerb, the verge and the grass beyond the wall are level. */
export function cityHeightAt(seed: number, x: number, z: number): number {
  return beyondRing(x, z) > 0 ? CURB_HEIGHT : heightAt(seed, x, z);
}

/**
 * How hard the car hits a kerb moving from `from` to `to` at `speed` m/s: 0 when no kerb is
 * crossed (the road's edge is the only kerb) or the car is barely moving, else 0.2 to 1,
 * harder when faster.
 */
export function kerbBump(from: Ground, to: Ground, speed: number): number {
  if (from === to || (from !== "asphalt" && to !== "asphalt")) return 0;
  const s = Math.abs(speed);
  return s < 0.5 ? 0 : Math.min(1, 0.2 + s / 18);
}
