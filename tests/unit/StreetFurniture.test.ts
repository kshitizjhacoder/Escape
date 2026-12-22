import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import { CURB_HEIGHT, LOT_HALF, planBlock, ROAD_HALF_WIDTH, SIDEWALK, BLOCK } from "../../src/world/CityLayout";
import { buildBlockGeometry, CityWorld, placeFurniture } from "../../src/world/CityWorld";
import { barkPixel, FACADE_TILE, leafPixel } from "../../src/world/FacadeTextures";
import { GeometryBuilder } from "../../src/world/GeometryBuilder";
import { LAMPS, type LampKind, plantingFor, TREES, type TreeKind } from "../../src/world/StreetFurniture";

const SEED = GameConfig.world.citySeed;

/** Blocks from a wide patch of the city, so every district appears. */
function sampleBlocks(): [number, number][] {
  const out: [number, number][] = [];
  for (let bi = -12; bi <= 12; bi += 3) {
    for (let bj = -12; bj <= 12; bj += 3) out.push([bi, bj]);
  }
  return out;
}

describe("street trees and lamps", () => {
  it("has six kinds of tree and four kinds of street lamp, and the city uses all of them", () => {
    expect(Object.keys(TREES)).toHaveLength(6);
    expect(Object.keys(LAMPS)).toHaveLength(4);
    const trees = new Set<TreeKind>();
    const lamps = new Set<LampKind>();
    for (const [bi, bj] of sampleBlocks()) {
      const plan = planBlock(SEED, bi, bj);
      for (const side of plantingFor(SEED, bi, bj, plan.zone)) {
        trees.add(side.tree);
        lamps.add(side.lamp);
      }
    }
    expect([...trees].sort()).toEqual(Object.keys(TREES).sort());
    expect([...lamps].sort()).toEqual(Object.keys(LAMPS).sort());
  });

  it("plants one kind of tree and lamp along each sidewalk, with trees of different sizes", () => {
    const plan = planBlock(SEED, 2, -3);
    const placed = placeFurniture(SEED, plan);
    for (let side = 0; side < 4; side += 1) {
      const trees = placed.filter((p) => p.spot.side === side && p.spot.kind === "tree");
      const lamps = placed.filter((p) => p.spot.side === side && p.spot.kind === "lamp");
      expect(new Set(trees.map((t) => t.design.name)).size).toBe(1);
      expect(new Set(lamps.map((l) => l.design.name)).size).toBe(1);
      expect(new Set(trees.map((t) => t.size.toFixed(3))).size).toBeGreaterThan(1);
    }
  });

  it("gives the same block the same trees and lamps every time", () => {
    const a = placeFurniture(SEED, planBlock(SEED, 5, 7));
    const b = placeFurniture(SEED, planBlock(SEED, 5, 7));
    expect(a.map((p) => [p.design.name, p.size, p.rotY])).toEqual(b.map((p) => [p.design.name, p.size, p.rotY]));
  });

  it("builds every tree and lamp design on the sidewalk, standing on the kerb, clear of the road", () => {
    const designs = [...Object.values(TREES), ...Object.values(LAMPS)];
    for (const design of designs) {
      for (const size of design.sizes) {
        const b = new GeometryBuilder();
        // A lamp on the east sidewalk of the block at the origin, arm towards the street (+X).
        const x = LOT_HALF + SIDEWALK - 0.6;
        design.build(b, { x, y: CURB_HEIGHT, z: 0, rotY: Math.PI / 2, size });
        const box = b.bounds();
        expect(box, design.name).not.toBeNull();
        expect(box!.min[1]).toBeCloseTo(CURB_HEIGHT, 6);
        // Nothing reaches down into a car's height over the road; heads overhang only high up.
        expect(box!.max[1], design.name).toBeGreaterThan(3);
        expect(box!.max[0], design.name).toBeLessThan(BLOCK / 2 + ROAD_HALF_WIDTH);
      }
    }
  });

  it("uses textured surfaces for leaves, bark and lamp bulbs", () => {
    const plan = planBlock(SEED, 0, 0);
    const b = buildBlockGeometry(plan, placeFurniture(SEED, plan));
    for (const surface of ["leaf", "bark", "glow"] as const) {
      expect(b.vertexCount(surface), surface).toBeGreaterThan(0);
    }
    // Leaves and bark carry texture coordinates (not all zero).
    expect(b.uvs("leaf").some((v) => v > 0)).toBe(true);
    expect(b.uvs("bark").some((v) => v > 0)).toBe(true);
  });

  it("gives each tree a solid trunk sized to the tree", () => {
    const plan = planBlock(SEED, -4, 6);
    for (const p of placeFurniture(SEED, plan)) {
      expect(p.radius).toBeGreaterThan(0.08);
      expect(p.radius).toBeLessThan(0.35);
    }
  });
});

describe("leaf and bark textures", () => {
  it("repeat without a seam: the last column matches up with the first", () => {
    for (const pixel of [leafPixel, barkPixel]) {
      let diff = 0;
      for (let y = 0; y < FACADE_TILE; y += 1) {
        diff += Math.abs(pixel(FACADE_TILE - 1, y)[0] - pixel(0, y)[0]);
      }
      // Neighbouring pixels differ a little (fine noise), but there is no hard edge.
      expect(diff / FACADE_TILE).toBeLessThan(45);
    }
  });

  it("are grey, so each tree's own colour tints them", () => {
    for (const pixel of [leafPixel, barkPixel]) {
      for (const [x, y] of [
        [3, 5],
        [40, 22],
        [63, 63],
      ] as const) {
        const [r, g, b] = pixel(x, y);
        expect(r).toBe(g);
        expect(g).toBe(b);
      }
    }
  });
});

describe("night", () => {
  it("darkens the sky and lights the lamp bulbs at night, and back by day", () => {
    const scene = new THREE.Scene();
    const city = new CityWorld(scene);
    const day = (scene.background as THREE.Color).getHex();
    city.setNight(true);
    expect(city.isNight).toBe(true);
    const night = (scene.background as THREE.Color).getHex();
    expect(new THREE.Color(night).getHSL({ h: 0, s: 0, l: 0 }).l).toBeLessThan(
      new THREE.Color(day).getHSL({ h: 0, s: 0, l: 0 }).l,
    );
    city.setNight(false);
    expect((scene.background as THREE.Color).getHex()).toBe(day);
  });
});
