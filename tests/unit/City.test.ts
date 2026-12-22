import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import { SPAWN_STATE } from "../../src/vehicle/PlayerVehicle";
import { BUILDING_DESIGNS, designsFor, ZONES } from "../../src/world/BuildingDesigns";
import {
  BLOCK,
  blockCentre,
  blockOf,
  FEATURED_PARKS,
  footprintOf,
  INNER_HALF,
  isPark,
  isOnRoad,
  LOT_DEPTH,
  LOT_GROUND,
  LOT_HALF,
  planBlock,
  ROAD_HALF_WIDTH,
  SETBACK,
  SIDEWALK,
  zoneOf,
} from "../../src/world/CityLayout";
import { buildBlockGeometry, CityWorld, parkTreeSpots, placeFurniture, snapToBlock } from "../../src/world/CityWorld";
import { PARK_PATH_HALF } from "../../src/world/Ground";
import { GeometryBuilder, SURFACES } from "../../src/world/GeometryBuilder";
import { seededRandom } from "../../src/world/Random";

const w = GameConfig.world;
const SEED = w.citySeed;
const EPS = 1e-6;

describe("street grid", () => {
  it("starts the car in the left lane of a street, in the middle of a block (not in a junction)", () => {
    expect(SPAWN_STATE.x).toBeCloseTo(-w.laneWidth / 2, 6);
    expect(SPAWN_STATE).toMatchObject({ z: 0, heading: 0, speed: 0 });
    expect(isOnRoad(SPAWN_STATE.x, SPAWN_STATE.z)).toBe(true);
    // Nearest cross street is half a block ahead and behind.
    expect(Math.abs(((SPAWN_STATE.z - BLOCK / 2) % BLOCK) + BLOCK) % BLOCK).toBeCloseTo(BLOCK / 2, 6);
  });

  it("has the streets, sidewalks and building lots fitting together across one block", () => {
    expect(ROAD_HALF_WIDTH + SIDEWALK + LOT_HALF).toBeCloseTo(BLOCK / 2, 9);
    expect(LOT_HALF).toBeGreaterThan(LOT_DEPTH);
    expect(INNER_HALF).toBeGreaterThan(0);
  });

  it("knows what is street and what is not", () => {
    expect(isOnRoad(0, 0)).toBe(true); // street along Z
    expect(isOnRoad(37, 50)).toBe(true); // street along X
    expect(isOnRoad(100 + 4.9, -333)).toBe(true);
    expect(isOnRoad(50, 0)).toBe(false); // middle of a block
    expect(isOnRoad(ROAD_HALF_WIDTH + 0.5, 0)).toBe(false); // sidewalk
  });

  it("finds the block a point is in, and its centre", () => {
    for (const [bi, bj] of [
      [0, 0],
      [-1, 0],
      [3, -7],
      [-12, 40],
    ] as const) {
      const c = blockCentre(bi, bj);
      expect(blockOf(c.x, c.z)).toEqual({ bi, bj });
      expect(blockOf(c.x + 44, c.z - 44)).toEqual({ bi, bj });
    }
  });

  it("starts downtown, with other districts further out", () => {
    expect(zoneOf(SEED, 0, 0)).toBe("commercial");
    expect(zoneOf(SEED, -1, 0)).toBe("commercial");
    const seen = new Set<string>();
    for (let bi = -30; bi < 30; bi += 3) for (let bj = -30; bj < 30; bj += 3) seen.add(zoneOf(SEED, bi, bj));
    expect([...seen].sort()).toEqual([...ZONES].sort());
  });
});

describe("the 25 building designs", () => {
  it("has exactly 25 designs with unique ids 1-25 and unique names", () => {
    expect(BUILDING_DESIGNS).toHaveLength(25);
    expect(BUILDING_DESIGNS.map((d) => d.id)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(new Set(BUILDING_DESIGNS.map((d) => d.name)).size).toBe(25);
  });

  it("gives every district a good mix of designs", () => {
    expect(designsFor("residential").length).toBeGreaterThanOrEqual(8);
    expect(designsFor("commercial").length).toBeGreaterThanOrEqual(10);
    expect(designsFor("industrial").length).toBeGreaterThanOrEqual(5);
  });

  it("has sizes that fit a lot, so every design can appear", () => {
    for (const d of BUILDING_DESIGNS) {
      expect(d.width[0], d.name).toBeLessThanOrEqual(d.width[1]);
      expect(d.depth[0], d.name).toBeLessThanOrEqual(d.depth[1]);
      expect(d.depth[0], d.name).toBeLessThanOrEqual(LOT_DEPTH - SETBACK[1]);
      // Every design fits along the long street fronts (the sides facing the streets along Z).
      expect(d.width[0], d.name).toBeLessThanOrEqual((LOT_HALF - SETBACK[0]) * 2 - 2);
    }
  });

  it("builds every design inside its own footprint, at any size", () => {
    for (const design of BUILDING_DESIGNS) {
      for (let k = 0; k < 12; k += 1) {
        const random = seededRandom(1000 + k);
        const width = design.width[0] + ((design.width[1] - design.width[0]) * k) / 11;
        const depth = design.depth[0] + ((design.depth[1] - design.depth[0]) * ((k * 7) % 12)) / 11;
        const b = new GeometryBuilder();
        design.build({ b, w: width, d: depth, random });
        const box = b.bounds();
        expect(box, design.name).not.toBeNull();
        if (!box) continue;
        const where = `${design.name} at ${width.toFixed(1)} × ${depth.toFixed(1)}`;
        expect(box.min[0], where).toBeGreaterThanOrEqual(-width / 2 - EPS);
        expect(box.max[0], where).toBeLessThanOrEqual(width / 2 + EPS);
        expect(box.min[2], where).toBeGreaterThanOrEqual(-depth / 2 - EPS);
        expect(box.max[2], where).toBeLessThanOrEqual(depth / 2 + EPS);
        expect(box.min[1], where).toBeGreaterThanOrEqual(-EPS);
        expect(box.max[1], where).toBeGreaterThan(2);
      }
    }
  });

  it("makes clean geometry: whole triangles, unit normals, no NaN", () => {
    for (const design of BUILDING_DESIGNS) {
      const b = new GeometryBuilder();
      design.build({ b, w: design.width[1], d: design.depth[1], random: seededRandom(design.id) });
      for (const s of SURFACES) {
        expect(b.vertexCount(s) % 3, design.name).toBe(0);
        const n = b.normals(s);
        for (let i = 0; i < n.length; i += 3) {
          expect(Math.hypot(n[i] as number, n[i + 1] as number, n[i + 2] as number)).toBeCloseTo(1, 5);
        }
        expect(b.positions(s).every(Number.isFinite), design.name).toBe(true);
      }
    }
  });

  it("varies: the same design gives different buildings with different seeds", () => {
    const heights = new Set<number>();
    for (let seed = 1; seed <= 10; seed += 1) {
      const b = new GeometryBuilder();
      BUILDING_DESIGNS[11]?.build({ b, w: 20, d: 20, random: seededRandom(seed) }); // glass tower
      heights.add(Math.round(b.bounds()?.max[1] ?? 0));
    }
    expect(heights.size).toBeGreaterThan(3);
  });
});

describe("geometry builder", () => {
  it("writes a box as five faces (no bottom), and puts windows on the walls only", () => {
    const b = new GeometryBuilder();
    b.box(0, 0, 0, 2, 3, 4, 0xffffff);
    expect(b.vertexCount("plain")).toBe(30);
    const f = new GeometryBuilder();
    f.box(0, 0, 0, 9, 12, 6, 0xffffff, { surface: "punched", cellWidth: 3, floorHeight: 3 });
    expect(f.vertexCount("punched")).toBe(24);
    expect(f.vertexCount("plain")).toBe(6); // the roof
    // Front wall: 9 m / 3 m = 3 window bays across, 12 m / 3 m = 4 floors up.
    const uv = f.uvs("punched");
    expect(Math.max(...uv.filter((_, i) => i % 2 === 0).slice(0, 6))).toBe(3);
    expect(Math.max(...uv.filter((_, i) => i % 2 === 1).slice(0, 6))).toBe(4);
  });

  it("turns parts like Object3D.rotation.y: local +Z faces (sin r, cos r)", () => {
    const b = new GeometryBuilder();
    b.place(10, 0, 20, Math.PI / 2);
    b.box(0, 0, 5, 1, 1, 1, 0xffffff); // 5 m in front of the origin
    const box = b.bounds();
    expect(box?.min[0]).toBeCloseTo(14.5, 6);
    expect(box?.max[0]).toBeCloseTo(15.5, 6);
    expect(box?.min[2]).toBeCloseTo(19.5, 6);
  });

  it("points every box face outwards", () => {
    const b = new GeometryBuilder();
    b.box(0, 0, 0, 2, 2, 2, 0xffffff);
    const p = b.positions("plain");
    const n = b.normals("plain");
    for (let i = 0; i < p.length; i += 9) {
      const cx = ((p[i] as number) + (p[i + 3] as number) + (p[i + 6] as number)) / 3;
      const cy = ((p[i + 1] as number) + (p[i + 4] as number) + (p[i + 7] as number)) / 3 - 1;
      const cz = ((p[i + 2] as number) + (p[i + 5] as number) + (p[i + 8] as number)) / 3;
      expect(cx * (n[i] as number) + cy * (n[i + 1] as number) + cz * (n[i + 2] as number)).toBeGreaterThan(0);
    }
  });
});

describe("block layout", () => {
  const sample: [number, number][] = [];
  for (let bi = -6; bi <= 6; bi += 1) for (let bj = -12; bj <= 12; bj += 1) sample.push([bi, bj]);

  it("gives the same block every time, and different blocks differ", () => {
    const a = planBlock(SEED, 2, -5);
    const b = planBlock(SEED, 2, -5);
    expect(b.lots.map((l) => [l.design.id, l.x, l.z, l.width])).toEqual(a.lots.map((l) => [l.design.id, l.x, l.z, l.width]));
    const c = planBlock(SEED, 3, -5);
    expect(c.lots.map((l) => l.design.id)).not.toEqual(a.lots.map((l) => l.design.id));
  });

  it("fills every block that is not a park with buildings along its streets", () => {
    for (const [bi, bj] of sample) {
      if (isPark(SEED, bi, bj)) continue;
      expect(planBlock(SEED, bi, bj).lots.length, `block ${bi},${bj}`).toBeGreaterThanOrEqual(6);
    }
  });

  it("keeps every building on its lot: inside the sidewalks and never overlapping another", () => {
    for (const [bi, bj] of sample) {
      const lots = planBlock(SEED, bi, bj).lots.map(footprintOf);
      for (const r of lots) {
        expect(r.minX).toBeGreaterThanOrEqual(-LOT_HALF + SETBACK[0] - EPS);
        expect(r.maxX).toBeLessThanOrEqual(LOT_HALF - SETBACK[0] + EPS);
        expect(r.minZ).toBeGreaterThanOrEqual(-LOT_HALF + SETBACK[0] - EPS);
        expect(r.maxZ).toBeLessThanOrEqual(LOT_HALF - SETBACK[0] + EPS);
      }
      for (let i = 0; i < lots.length; i += 1) {
        for (let j = i + 1; j < lots.length; j += 1) {
          const a = lots[i]!;
          const b = lots[j]!;
          const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
          const overlapZ = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
          expect(overlapX <= EPS || overlapZ <= EPS, `block ${bi},${bj}: lots ${i} and ${j} overlap`).toBe(true);
        }
      }
    }
  });

  it("builds each building inside its lot, turned to face its street", () => {
    for (const [bi, bj] of sample.slice(0, 60)) {
      for (const lot of planBlock(SEED, bi, bj).lots) {
        const b = new GeometryBuilder();
        b.place(lot.x, LOT_GROUND, lot.z, lot.rotY);
        lot.design.build({ b, w: lot.width, d: lot.depth, random: seededRandom(lot.seed) });
        const box = b.bounds()!;
        const r = footprintOf(lot);
        expect(box.min[0]).toBeGreaterThanOrEqual(r.minX - EPS);
        expect(box.max[0]).toBeLessThanOrEqual(r.maxX + EPS);
        expect(box.min[2]).toBeGreaterThanOrEqual(r.minZ - EPS);
        expect(box.max[2]).toBeLessThanOrEqual(r.maxZ + EPS);
      }
    }
  });

  it("faces street-side buildings towards their street", () => {
    for (const lot of planBlock(SEED, 1, 1).lots) {
      if (lot.x === 0 && lot.z === 0) continue; // the middle building
      const fx = Math.sin(lot.rotY);
      const fz = Math.cos(lot.rotY);
      // The front points away from the block centre, towards the nearest street.
      expect(fx * lot.x + fz * lot.z).toBeGreaterThan(0);
    }
  });

  it("uses all 25 designs across the city, chosen at random", () => {
    const counts = new Map<number, number>();
    for (const [bi, bj] of sample) {
      for (const lot of planBlock(SEED, bi, bj).lots) counts.set(lot.design.id, (counts.get(lot.design.id) ?? 0) + 1);
    }
    expect([...counts.keys()].sort((a, b) => a - b)).toEqual(BUILDING_DESIGNS.map((d) => d.id));
  });

  it("makes some blocks parks: no buildings, a lawn with paths, and trees off the paths", () => {
    const parks = sample.filter(([bi, bj]) => isPark(SEED, bi, bj));
    expect(parks.length).toBeGreaterThan(3);
    expect(parks.length).toBeLessThan(sample.length / 4);
    // Never downtown round the start, and always one just ahead of it on the left.
    for (let bi = -2; bi <= 1; bi += 1) for (let bj = -2; bj <= 2; bj += 1) expect(isPark(SEED, bi, bj)).toBe(false);
    expect(parks).toContainEqual([...FEATURED_PARKS[0]!]);
    for (const [bi, bj] of parks) {
      const plan = planBlock(SEED, bi, bj);
      expect(plan.park).toBe(true);
      expect(plan.lots).toHaveLength(0);
      const trees = parkTreeSpots(SEED, bi, bj);
      expect(trees.length).toBeGreaterThanOrEqual(10);
      for (const t of trees) {
        expect(Math.min(Math.abs(t.x), Math.abs(t.z))).toBeGreaterThan(PARK_PATH_HALF + 1);
        expect(Math.max(Math.abs(t.x), Math.abs(t.z))).toBeLessThan(LOT_HALF - 2);
      }
      // The park trees are furniture like the street trees: solid, and can be knocked over.
      const furniture = placeFurniture(SEED, plan);
      expect(furniture.filter((f) => f.spot.side === -1)).toHaveLength(trees.length);
      expect(buildBlockGeometry(plan, furniture).vertexCount("grass")).toBeGreaterThan(0);
    }
  });

  it("draws grass only in residential blocks and parks", () => {
    for (const [bi, bj] of sample.slice(0, 80)) {
      const plan = planBlock(SEED, bi, bj);
      const grass = buildBlockGeometry(plan).vertexCount("grass");
      if (plan.park || plan.zone === "residential") expect(grass).toBeGreaterThan(0);
      else expect(grass).toBe(0);
    }
  });

  it("puts tall buildings downtown and low ones in residential streets", () => {
    const tallest = (bi: number, bj: number): number => buildBlockGeometry(planBlock(SEED, bi, bj)).bounds()?.max[1] ?? 0;
    expect(Math.max(tallest(0, 0), tallest(-1, 0), tallest(0, -1), tallest(-1, -1))).toBeGreaterThan(40);
    const residential = sample.filter(([bi, bj]) => zoneOf(SEED, bi, bj) === "residential").slice(0, 10);
    expect(residential.length).toBeGreaterThan(0);
    for (const [bi, bj] of residential) expect(tallest(bi, bj)).toBeLessThan(35);
  });
});

describe("city world", () => {
  const radius = w.blockRadius;
  const full = (2 * radius + 1) ** 2;

  it("builds every block around the car on the first frame", () => {
    const city = new CityWorld(new THREE.Scene());
    city.update(SPAWN_STATE.x, SPAWN_STATE.z);
    expect(city.loadedBlocks).toBe(full);
    expect(city.pendingBlocks).toBe(0);
    const group = city.blockGroup(0, 0);
    expect(group?.position.x).toBe(blockCentre(0, 0).x);
    expect(group?.children.length).toBeGreaterThanOrEqual(2);
  });

  it("builds new blocks ahead a few per frame and removes blocks far behind", () => {
    const city = new CityWorld(new THREE.Scene());
    city.update(0, 0);
    // Drive three blocks along -Z.
    const z = -3 * BLOCK;
    city.update(-1.75, z);
    expect(city.pendingBlocks).toBeGreaterThan(0);
    expect(city.loadedBlocks).toBeLessThanOrEqual(full + 2 * radius + 3 + w.blocksPerFrame);
    for (let i = 0; i < 50; i += 1) city.update(-1.75, z);
    expect(city.pendingBlocks).toBe(0);
    expect(city.blockGroup(0, -3 - radius)).toBeDefined(); // ahead, at the edge
    expect(city.blockGroup(0, radius + 1)).toBeUndefined(); // far behind: removed
  });

  it("covers the view past the fog in every direction", () => {
    expect((radius + 0.5) * BLOCK - BLOCK).toBeGreaterThan(w.fogFar);
    expect(w.streetHalfExtent - BLOCK / 2).toBeGreaterThan(w.fogFar);
  });

  it("moves the street pattern only in whole blocks, so it never jumps", () => {
    const city = new CityWorld(new THREE.Scene());
    for (const [x, z] of [
      [0, 0],
      [-1.75, -49],
      [-1.75, -51],
      [260, -12345.6],
    ] as const) {
      city.update(x, z);
      expect(city.streetsOrigin.x % BLOCK).toBeCloseTo(0, 9);
      expect(city.streetsOrigin.z % BLOCK).toBeCloseTo(0, 9);
      expect(city.streetsOrigin.z).toBe(snapToBlock(z));
    }
  });

  it("rebuilds a block exactly the same after driving away and back", () => {
    const count = (): number => buildBlockGeometry(planBlock(SEED, 4, 9)).vertexCount("plain");
    expect(count()).toBe(count());
  });

  it("hides the far city with fog in the sky colour", () => {
    const scene = new THREE.Scene();
    new CityWorld(scene);
    expect(scene.fog).toBeInstanceOf(THREE.Fog);
    const fog = scene.fog as THREE.Fog;
    expect(fog.far).toBe(w.fogFar);
    expect(fog.color.getHex()).toBe(new THREE.Color(w.skyColor).getHex());
  });
});
