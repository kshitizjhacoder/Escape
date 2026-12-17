import { GameConfig } from "../core/GameConfig";
import { type BuildingDesign, designsFor, type Zone } from "./BuildingDesigns";
import { between, hash3, pick, seededRandom } from "./Random";

const w = GameConfig.world;

/**
 * City grid. Streets along Z run at x = k × BLOCK (the car starts on the one at x = 0).
 * Streets along X run at z = (k + ½) × BLOCK, so the car starts in the middle of a block,
 * not in a junction. Block (bi, bj) is the square between those streets, centred at
 * ((bi + ½) × BLOCK, bj × BLOCK).
 */
export const BLOCK = w.blockSize;
/** Half the street width: two lanes plus a parking shoulder on each side. */
export const ROAD_HALF_WIDTH = w.laneWidth + w.shoulderWidth;
export const SIDEWALK = w.sidewalkWidth;
/** Half the size of the buildable square inside each block (inside the sidewalks). */
export const LOT_HALF = BLOCK / 2 - ROAD_HALF_WIDTH - SIDEWALK;
/** How deep the building lots along each street are. */
export const LOT_DEPTH = w.lotDepth;
/** Half the size of the square left in the middle of a block, behind the street lots. */
export const INNER_HALF = LOT_HALF - LOT_DEPTH;
/** Sidewalk (kerb) height and the height of the ground the buildings stand on. */
export const CURB_HEIGHT = 0.18;
export const LOT_GROUND = 0.12;
/** Buildings stand this far back from the sidewalk. */
export const SETBACK: readonly [number, number] = [1, 2.5];

export interface BlockIndex {
  readonly bi: number;
  readonly bj: number;
}

export function blockCentre(bi: number, bj: number): { x: number; z: number } {
  return { x: (bi + 0.5) * BLOCK, z: bj * BLOCK };
}

/** The block whose square (out to the street centre lines) contains the point. */
export function blockOf(x: number, z: number): BlockIndex {
  // `+ 0` turns -0 into 0.
  return { bi: Math.floor(x / BLOCK) + 0, bj: Math.round(z / BLOCK) + 0 };
}

/** Distance from `v` to the nearest multiple of BLOCK (plus `offset`). */
function distanceToLine(v: number, offset: number): number {
  const t = (v - offset) / BLOCK;
  return Math.abs(t - Math.round(t)) * BLOCK;
}

/** True on the paved street (between the kerbs), false on sidewalks and inside blocks. */
export function isOnRoad(x: number, z: number): boolean {
  return distanceToLine(x, 0) <= ROAD_HALF_WIDTH || distanceToLine(z, BLOCK / 2) <= ROAD_HALF_WIDTH;
}

/** The 4 × 5 blocks around the start: always downtown, never a park. */
function isDowntownCore(bi: number, bj: number): boolean {
  return Math.abs(bi + 0.5) <= 1.5 && Math.abs(bj) <= 2;
}

/** Chance that a block is a park (lawn, paths and trees, no buildings), by district. */
const PARK_CHANCE: Record<Zone, number> = { residential: 0.2, commercial: 0.1, industrial: 0.05 };

/**
 * Parks always present: the block on the left of the starting street, just past downtown
 * (300 m straight ahead of the spawn), so the first drive passes a park.
 */
export const FEATURED_PARKS: readonly (readonly [number, number])[] = [[-1, -3]];

/**
 * True if the block is a park: grass with crossing paths and trees, and no buildings.
 * Cheap (no layout is planned), so it can be asked for any point every frame.
 */
export function isPark(seed: number, bi: number, bj: number): boolean {
  if (FEATURED_PARKS.some(([pi, pj]) => pi === bi && pj === bj)) return true;
  if (isDowntownCore(bi, bj)) return false;
  return seededRandom(hash3(seed ^ 0x9a7c3, bi, bj))() < PARK_CHANCE[zoneOf(seed, bi, bj)];
}

/**
 * District of a block. The blocks around the start are downtown (commercial), so the first
 * thing the player sees is the city centre. Elsewhere, groups of 3 × 3 blocks share a district.
 */
export function zoneOf(seed: number, bi: number, bj: number): Zone {
  if (isDowntownCore(bi, bj)) return "commercial";
  const roll = seededRandom(hash3(seed ^ 0x5bd1e995, Math.floor(bi / 3), Math.floor(bj / 3)))();
  if (roll < 0.45) return "residential";
  if (roll < 0.8) return "commercial";
  return "industrial";
}

/** One building placed in a block. Positions are relative to the block centre. */
export interface Lot {
  readonly design: BuildingDesign;
  readonly x: number;
  readonly z: number;
  /** Which way the front faces: 0 → +Z, π/2 → +X, π → -Z, -π/2 → -X. Always towards a street. */
  readonly rotY: number;
  /** Frontage and depth given to the design. */
  readonly width: number;
  readonly depth: number;
  /** Colour brightness variation. */
  readonly shade: number;
  /** Seed for the design's own random choices (colours, floors). */
  readonly seed: number;
}

export interface BlockPlan {
  readonly bi: number;
  readonly bj: number;
  readonly zone: Zone;
  /** A park: lawn, paths and trees instead of buildings (`lots` is empty). */
  readonly park: boolean;
  readonly lots: readonly Lot[];
}

/** The axis-aligned ground rectangle a lot covers, relative to the block centre. */
export function footprintOf(lot: Lot): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const turned = Math.abs(Math.sin(lot.rotY)) > 0.5;
  const halfX = (turned ? lot.depth : lot.width) / 2;
  const halfZ = (turned ? lot.width : lot.depth) / 2;
  return { minX: lot.x - halfX, maxX: lot.x + halfX, minZ: lot.z - halfZ, maxZ: lot.z + halfZ };
}

const GAPS: Record<Zone, readonly [number, number]> = {
  residential: [1.5, 4],
  commercial: [0, 1.2],
  industrial: [2, 5],
};

/** Chance that the middle of a block gets a building too (tall ones show over the street fronts). */
const INNER_CHANCE: Record<Zone, number> = { residential: 0.4, commercial: 0.85, industrial: 0.5 };

/**
 * The four street sides of a block. The sides facing the Z streets (±X) run the full length;
 * the sides facing the X streets (±Z) fill the gap between them. `rotY` turns a building's
 * front (+Z) to face that street.
 */
const SIDES = [
  { rotY: Math.PI / 2, normal: [1, 0], from: -LOT_HALF + SETBACK[0], to: LOT_HALF - SETBACK[0] },
  { rotY: -Math.PI / 2, normal: [-1, 0], from: -LOT_HALF + SETBACK[0], to: LOT_HALF - SETBACK[0] },
  { rotY: 0, normal: [0, 1], from: -INNER_HALF, to: INNER_HALF },
  { rotY: Math.PI, normal: [0, -1], from: -INNER_HALF, to: INNER_HALF },
] as const;

/**
 * Lay out one block: walk along each street side, placing random designs of the block's district
 * one after another, facing the street, then maybe one more in the middle.
 * The same seed and block always give the same layout.
 */
export function planBlock(seed: number, bi: number, bj: number): BlockPlan {
  const zone = zoneOf(seed, bi, bj);
  if (isPark(seed, bi, bj)) return { bi, bj, zone, park: true, lots: [] };
  const random = seededRandom(hash3(seed, bi, bj));
  const designs = designsFor(zone);
  const lots: Lot[] = [];
  const nextSeed = (): number => Math.floor(random() * 0xffffffff);

  for (const side of SIDES) {
    let t = side.from + between(random, 0, 2);
    for (;;) {
      const remaining = side.to - t;
      const setback = between(random, SETBACK[0], SETBACK[1]);
      const maxDepth = LOT_DEPTH - setback;
      const fits = designs.filter((d) => d.width[0] <= remaining && d.depth[0] <= maxDepth);
      if (fits.length === 0) break;
      const design = pick(random, fits);
      const width = between(random, design.width[0], Math.min(design.width[1], remaining));
      const depth = between(random, design.depth[0], Math.min(design.depth[1], maxDepth));
      const along = t + width / 2;
      const out = LOT_HALF - setback - depth / 2;
      const [nx, nz] = side.normal;
      lots.push({
        design,
        x: nx !== 0 ? nx * out : along,
        z: nz !== 0 ? nz * out : along,
        rotY: side.rotY,
        width,
        depth,
        shade: between(random, 0.9, 1.08),
        seed: nextSeed(),
      });
      t += width + between(random, GAPS[zone][0], GAPS[zone][1]);
    }
  }

  if (random() < INNER_CHANCE[zone]) {
    const size = INNER_HALF * 2;
    const fits = designs.filter((d) => d.width[0] <= size && d.depth[0] <= size);
    if (fits.length > 0) {
      const design = pick(random, fits);
      lots.push({
        design,
        x: 0,
        z: 0,
        rotY: pick(random, [0, Math.PI / 2, Math.PI, -Math.PI / 2]),
        width: between(random, design.width[0], Math.min(design.width[1], size)),
        depth: between(random, design.depth[0], Math.min(design.depth[1], size)),
        shade: between(random, 0.9, 1.08),
        seed: nextSeed(),
      });
    }
  }

  return { bi, bj, zone, park: false, lots };
}
