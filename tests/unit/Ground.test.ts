import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import { SPAWN_STATE } from "../../src/vehicle/PlayerVehicle";
import {
  BLOCK,
  blockCentre,
  CURB_HEIGHT,
  FEATURED_PARKS,
  footprintOf,
  isOnRoad,
  isPark,
  LOT_GROUND,
  LOT_HALF,
  planBlock,
  ROAD_HALF_WIDTH,
  SIDEWALK,
  zoneOf,
} from "../../src/world/CityLayout";
import { buildBlockGeometry, CityWorld, placeFurniture } from "../../src/world/CityWorld";
import { grassPixel } from "../../src/world/FacadeTextures";
import type { GeometryBuilder, Surface } from "../../src/world/GeometryBuilder";
import {
  type Ground,
  groundAt,
  heightAt,
  isGreen,
  isGreenBlock,
  kerbBump,
  PARK_PATH_HALF,
  PARK_PATH_RISE,
  VERGE_END,
  VERGE_HEIGHT,
  VERGE_INNER,
  VERGE_OUTER,
} from "../../src/world/Ground";

const SEED = GameConfig.world.citySeed;

/** Blocks in a 13 × 25 area around the start. */
const SAMPLE: [number, number][] = [];
for (let bi = -6; bi <= 6; bi += 1) for (let bj = -12; bj <= 12; bj += 1) SAMPLE.push([bi, bj]);

const greenBlock = SAMPLE.find(([bi, bj]) => zoneOf(SEED, bi, bj) === "residential" && !isPark(SEED, bi, bj));
const greyBlock = SAMPLE.find(([bi, bj]) => zoneOf(SEED, bi, bj) !== "residential" && !isPark(SEED, bi, bj));

/** World point at block-local (lx, lz). */
function at(block: readonly [number, number], lx: number, lz: number): Ground {
  const c = blockCentre(block[0], block[1]);
  return groundAt(SEED, c.x + lx, c.z + lz);
}

/**
 * The surface of the highest level ground-height triangle (grass, paving or path) over
 * block-local (x, z), or null if none of the block's own ground covers it (the shared
 * sidewalks and road are drawn elsewhere).
 */
function topGroundSurface(b: GeometryBuilder, x: number, z: number): Surface | null {
  let best: Surface | null = null;
  let bestY = -Infinity;
  for (const s of ["plain", "grass"] as const) {
    const p = b.positions(s);
    const n = b.normals(s);
    for (let i = 0; i < p.length; i += 9) {
      if ((n[i + 1] as number) < 0.99) continue;
      const y = p[i + 1] as number;
      if (y > 0.5 || y <= bestY) continue;
      const [ax, az, bx, bz, cx, cz] = [p[i], p[i + 2], p[i + 3], p[i + 5], p[i + 6], p[i + 8]] as number[];
      const d = (bz! - cz!) * (ax! - cx!) + (cx! - bx!) * (az! - cz!);
      const u = ((bz! - cz!) * (x - cx!) + (cx! - bx!) * (z - cz!)) / d;
      const v = ((cz! - az!) * (x - cx!) + (ax! - cx!) * (z - cz!)) / d;
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
      best = s;
      bestY = y;
    }
  }
  return best;
}

describe("groundAt", () => {
  it("finds the sample blocks it needs", () => {
    expect(greenBlock).toBeDefined();
    expect(greyBlock).toBeDefined();
    expect(SAMPLE.some(([bi, bj]) => isPark(SEED, bi, bj))).toBe(true);
  });

  it("is asphalt on every street, and all the way down the starting lane", () => {
    expect(groundAt(SEED, SPAWN_STATE.x, SPAWN_STATE.z)).toBe("asphalt");
    for (let z = 0; z > -2000; z -= 7.3) expect(groundAt(SEED, -1.75, z)).toBe("asphalt");
    for (let x = -500; x < 500; x += 3.7) expect(groundAt(SEED, x, 50 + 2)).toBe("asphalt");
    for (let i = 0; i < 400; i += 1) {
      const x = Math.sin(i * 12.9898) * 900;
      const z = Math.cos(i * 78.233) * 900;
      if (isOnRoad(x, z)) expect(groundAt(SEED, x, z)).toBe("asphalt");
      else expect(groundAt(SEED, x, z)).not.toBe("asphalt");
    }
  });

  it("is paving on the sidewalks and yards of commercial and industrial blocks", () => {
    const b = greyBlock!;
    for (const [lx, lz] of [
      [0, 0],
      [20, -30],
      [LOT_HALF + 1, 0],
      [LOT_HALF + SIDEWALK / 2, 10],
      [-10, -(LOT_HALF + 2)],
    ] as const) {
      expect(at(b, lx, lz)).toBe("sidewalk");
    }
    // Downtown, round the start, is all paved.
    expect(groundAt(SEED, -ROAD_HALF_WIDTH - 2, 0)).toBe("sidewalk");
    expect(groundAt(SEED, -30, 10)).toBe("sidewalk");
  });

  it("is grass on residential lawns and on the verge strip of their sidewalks", () => {
    const b = greenBlock!;
    expect(at(b, 0, 0)).toBe("grass");
    expect(at(b, 30, -35)).toBe("grass");
    const middle = (VERGE_INNER + VERGE_OUTER) / 2;
    for (const [lx, lz] of [
      [LOT_HALF + middle, 0],
      [-(LOT_HALF + middle), 20],
      [5, LOT_HALF + middle],
      [-30, -(LOT_HALF + middle)],
    ] as const) {
      expect(at(b, lx, lz)).toBe("grass");
    }
    // The footpath next to the lots and the kerb stone are paved, and so are the corners.
    expect(at(b, LOT_HALF + VERGE_INNER / 2, 0)).toBe("sidewalk");
    expect(at(b, LOT_HALF + (VERGE_OUTER + SIDEWALK) / 2, 0)).toBe("sidewalk");
    expect(at(b, LOT_HALF + middle, VERGE_END + 1)).toBe("sidewalk");
    expect(at(b, LOT_HALF + 2, LOT_HALF + 2)).toBe("sidewalk");
  });

  it("is grass in a park, except on the two paths crossing it", () => {
    for (const park of FEATURED_PARKS) {
      expect(isPark(SEED, park[0], park[1])).toBe(true);
      expect(at(park, 20, 20)).toBe("grass");
      expect(at(park, -30, 12)).toBe("grass");
      expect(at(park, 0, 25)).toBe("sidewalk");
      expect(at(park, -25, PARK_PATH_HALF - 0.1)).toBe("sidewalk");
      expect(at(park, -25, PARK_PATH_HALF + 0.1)).toBe("grass");
    }
  });

  it("agrees with the block plans on which blocks are green", () => {
    for (const [bi, bj] of SAMPLE) {
      const plan = planBlock(SEED, bi, bj);
      expect(isGreenBlock(SEED, bi, bj)).toBe(isGreen(plan.zone, plan.park));
      expect(plan.park).toBe(isPark(SEED, bi, bj));
    }
  });

  it("matches what is drawn: grass where it says grass, paving where it says paving", () => {
    const blocks = [greenBlock!, greyBlock!, ...FEATURED_PARKS, ...SAMPLE.filter(([bi, bj]) => isPark(SEED, bi, bj)).slice(0, 2)];
    for (const [bi, bj] of blocks) {
      const plan = planBlock(SEED, bi, bj);
      const furniture = placeFurniture(SEED, plan);
      const b = buildBlockGeometry(plan, furniture);
      const c = blockCentre(bi, bj);
      const footprints = plan.lots.map(footprintOf);
      let checked = 0;
      for (let lx = -BLOCK / 2 + 0.37; lx < BLOCK / 2; lx += 2.9) {
        for (let lz = -BLOCK / 2 + 0.61; lz < BLOCK / 2; lz += 2.9) {
          // Skip the ground under buildings, trees and lamps: they stand on it.
          if (footprints.some((r) => lx > r.minX - 0.5 && lx < r.maxX + 0.5 && lz > r.minZ - 0.5 && lz < r.maxZ + 0.5)) continue;
          if (furniture.some((f) => Math.hypot(f.spot.x - c.x - lx, f.spot.z - c.z - lz) < 1.5)) continue;
          const ground = groundAt(SEED, c.x + lx, c.z + lz);
          const drawn = topGroundSurface(b, lx, lz);
          const where = `block ${bi},${bj} at ${lx.toFixed(2)}, ${lz.toFixed(2)}: ${ground} but drawn ${drawn}`;
          const inLot = Math.abs(lx) <= LOT_HALF && Math.abs(lz) <= LOT_HALF;
          if (ground === "grass") expect(drawn, where).toBe("grass");
          else if (ground === "sidewalk" && inLot) expect(drawn, where).toBe("plain");
          else expect(drawn, where).not.toBe("grass");
          checked += 1;
        }
      }
      expect(checked).toBeGreaterThan(200);
    }
  });
});

describe("kerbBump", () => {
  it("bumps only when crossing the road's edge, harder when faster", () => {
    expect(kerbBump("asphalt", "asphalt", 20)).toBe(0);
    expect(kerbBump("sidewalk", "grass", 20)).toBe(0);
    expect(kerbBump("asphalt", "sidewalk", 0.2)).toBe(0);
    const slow = kerbBump("asphalt", "sidewalk", 3);
    const fast = kerbBump("sidewalk", "asphalt", 15);
    expect(slow).toBeGreaterThan(0);
    expect(fast).toBeGreaterThan(slow);
    expect(kerbBump("asphalt", "grass", 40)).toBe(1);
  });
});

describe("grass texture", () => {
  it("is near-grey (the vertex colour tints it) with light and dark variation", () => {
    const values: number[] = [];
    for (let i = 0; i < 64; i += 1) {
      const [l] = grassPixel(0, i);
      const [r] = grassPixel(63, i);
      values.push(l, r);
      for (const [x, y] of [
        [i, 10],
        [20, i],
      ] as const) {
        const [rr, g, b] = grassPixel(x, y);
        expect(Math.abs(rr - g)).toBeLessThan(80);
        expect(Math.abs(b - g)).toBeLessThan(60);
      }
    }
    expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(30);
  });
});

/** Height of the highest level ground triangle (below 0.5 m) over block-local (x, z), or null. */
function topGroundHeight(b: GeometryBuilder, x: number, z: number): number | null {
  let bestY: number | null = null;
  for (const s of ["plain", "grass"] as const) {
    const p = b.positions(s);
    const n = b.normals(s);
    for (let i = 0; i < p.length; i += 9) {
      if ((n[i + 1] as number) < 0.99) continue;
      const y = p[i + 1] as number;
      if (y > 0.5 || (bestY !== null && y <= bestY)) continue;
      const [ax, az, bx, bz, cx, cz] = [p[i], p[i + 2], p[i + 3], p[i + 5], p[i + 6], p[i + 8]] as number[];
      const d = (bz! - cz!) * (ax! - cx!) + (cx! - bx!) * (az! - cz!);
      const u = ((bz! - cz!) * (x - cx!) + (cx! - bx!) * (z - cz!)) / d;
      const v = ((cz! - az!) * (x - cx!) + (ax! - cx!) * (z - cz!)) / d;
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
      bestY = y;
    }
  }
  return bestY;
}

describe("heightAt", () => {
  const height = (block: readonly [number, number], lx: number, lz: number): number => {
    const c = blockCentre(block[0], block[1]);
    return heightAt(SEED, c.x + lx, c.z + lz);
  };

  it("is 0 exactly where the ground is asphalt, and raised everywhere else", () => {
    expect(heightAt(SEED, SPAWN_STATE.x, SPAWN_STATE.z)).toBe(0);
    for (let i = 0; i < 600; i += 1) {
      const x = Math.sin(i * 12.9898) * 900;
      const z = Math.cos(i * 78.233) * 900;
      const h = heightAt(SEED, x, z);
      if (groundAt(SEED, x, z) === "asphalt") expect(h).toBe(0);
      else expect(h).toBeGreaterThanOrEqual(LOT_GROUND);
    }
  });

  it("steps up by the kerb height at the road's edge", () => {
    expect(heightAt(SEED, -ROAD_HALF_WIDTH + 0.01, 10)).toBe(0);
    expect(heightAt(SEED, -ROAD_HALF_WIDTH - 0.01, 10)).toBe(CURB_HEIGHT);
    expect(heightAt(SEED, ROAD_HALF_WIDTH + 0.01, 10)).toBe(CURB_HEIGHT);
  });

  it("follows the sidewalk, verge, lot and park path heights", () => {
    const g = greenBlock!;
    const middle = (VERGE_INNER + VERGE_OUTER) / 2;
    expect(height(g, LOT_HALF + VERGE_INNER / 2, 0)).toBe(CURB_HEIGHT);
    expect(height(g, LOT_HALF + middle, 0)).toBeCloseTo(CURB_HEIGHT + VERGE_HEIGHT, 9);
    expect(height(g, 0, 0)).toBe(LOT_GROUND);
    expect(height(greyBlock!, LOT_HALF + 2, 0)).toBe(CURB_HEIGHT);
    expect(height(greyBlock!, 10, 10)).toBe(LOT_GROUND);
    const park = FEATURED_PARKS[0]!;
    expect(height(park, 0, 25)).toBeCloseTo(LOT_GROUND + PARK_PATH_RISE, 9);
    expect(height(park, 20, 20)).toBe(LOT_GROUND);
  });

  it("matches the heights drawn in the blocks", () => {
    const blocks = [greenBlock!, greyBlock!, ...FEATURED_PARKS];
    for (const [bi, bj] of blocks) {
      const plan = planBlock(SEED, bi, bj);
      const furniture = placeFurniture(SEED, plan);
      const b = buildBlockGeometry(plan, furniture);
      const c = blockCentre(bi, bj);
      const footprints = plan.lots.map(footprintOf);
      let checked = 0;
      for (let lx = -BLOCK / 2 + 0.37; lx < BLOCK / 2; lx += 2.9) {
        for (let lz = -BLOCK / 2 + 0.61; lz < BLOCK / 2; lz += 2.9) {
          if (footprints.some((r) => lx > r.minX - 0.5 && lx < r.maxX + 0.5 && lz > r.minZ - 0.5 && lz < r.maxZ + 0.5)) continue;
          if (furniture.some((f) => Math.hypot(f.spot.x - c.x - lx, f.spot.z - c.z - lz) < 1.5)) continue;
          const h = heightAt(SEED, c.x + lx, c.z + lz);
          const drawn = topGroundHeight(b, lx, lz);
          const where = `block ${bi},${bj} at ${lx.toFixed(2)}, ${lz.toFixed(2)}`;
          const inLot = Math.abs(lx) <= LOT_HALF && Math.abs(lz) <= LOT_HALF;
          if (inLot || groundAt(SEED, c.x + lx, c.z + lz) === "grass") {
            // Lots, lawns, paths and verges are drawn by the block itself.
            expect(drawn, where).not.toBeNull();
            expect(h, where).toBeCloseTo(drawn!, 6);
          } else if (isOnRoad(c.x + lx, c.z + lz)) {
            expect(h, where).toBe(0);
          } else {
            // The paved sidewalk ring is the shared street slab, CURB_HEIGHT tall.
            expect(h, where).toBe(CURB_HEIGHT);
          }
          checked += 1;
        }
      }
      expect(checked).toBeGreaterThan(200);
    }
  });

  it("is what CityWorld.heightAt answers", () => {
    const world = new CityWorld(new THREE.Scene());
    for (const [x, z] of [
      [-1.75, 0],
      [-7, 12],
      [-60, -280],
      [130, 40],
    ] as const) {
      expect(world.heightAt(x, z)).toBe(heightAt(SEED, x, z));
    }
  });
});

describe("CityWorld.groundAt", () => {
  it("answers for the world's own city", () => {
    const world = new CityWorld(new THREE.Scene());
    const [bi, bj] = FEATURED_PARKS[0]!;
    const c = blockCentre(bi, bj);
    expect(world.groundAt(c.x + 20, c.z + 20)).toBe("grass");
    expect(world.groundAt(-1.75, 0)).toBe("asphalt");
    expect(world.groundAt(c.x + 7, c.z - 33)).toBe(groundAt(SEED, c.x + 7, c.z - 33));
  });
});
