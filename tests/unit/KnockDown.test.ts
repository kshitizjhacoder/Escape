import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import type { Collider } from "../../src/physics/Collision";
import { blockCentre, blockOf, FEATURED_PARKS, LOT_GROUND, planBlock } from "../../src/world/CityLayout";
import { buildBlockGeometry, CityWorld, placeFurniture } from "../../src/world/CityWorld";
import { SURFACES, type Surface, type VertexRanges } from "../../src/world/GeometryBuilder";

const SEED = GameConfig.world.citySeed;
const BI = 1;
const BJ = 2;

/** A fresh city with the block (BI, BJ) and its neighbours built. */
function city(): { world: CityWorld; near: readonly Collider[] } {
  const world = new CityWorld(new THREE.Scene());
  const { x, z } = blockCentre(BI, BJ);
  return { world, near: world.collidersNear(x, z) };
}

/** The furniture of block (BI, BJ), with each item's vertex ranges. */
function furnitureOfBlock(): { spot: { kind: string; x: number; z: number }; rotY: number; ranges: VertexRanges }[] {
  const plan = planBlock(SEED, BI, BJ);
  const furniture = placeFurniture(SEED, plan);
  const builder = buildBlockGeometry(plan, furniture);
  return furniture.map((item, i) => ({ spot: item.spot, rotY: item.rotY, ranges: builder.furnitureRanges[i] as VertexRanges }));
}

/** The position arrays of the block's meshes, by surface. */
function positions(world: CityWorld): Partial<Record<Surface, Float32Array>> {
  const out: Partial<Record<Surface, Float32Array>> = {};
  for (const child of world.blockGroup(BI, BJ)?.children ?? []) {
    if (child instanceof THREE.Mesh) {
      out[child.name as Surface] = (child.geometry.getAttribute("position") as THREE.BufferAttribute).array as Float32Array;
    }
  }
  return out;
}

/** Collider of block (BI, BJ) of the given kind. */
function pick(near: readonly Collider[], what: "tree" | "pole"): Collider {
  const found = near.find((c) => {
    if (c.kind !== "circle" || c.what !== what) return false;
    const b = blockOf(c.x, c.z);
    return b.bi === BI && b.bj === BJ;
  });
  if (!found) throw new Error(`no ${what} in block`);
  return found;
}

/** Vertices of an item, world-free (block-local) [x, y, z] triples. */
function itemVertices(arrays: Partial<Record<Surface, Float32Array>>, ranges: VertexRanges): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const s of SURFACES) {
    const [first, end] = ranges[s];
    const a = arrays[s];
    if (!a) continue;
    for (let i = first; i < end; i += 1) out.push([a[i * 3] as number, a[i * 3 + 1] as number, a[i * 3 + 2] as number]);
  }
  return out;
}

function knockAndCheck(what: "tree" | "pole"): void {
  const { world, near } = city();
  const collider = pick(near, what);
  if (collider.kind !== "circle") throw new Error("expected circle");
  const items = furnitureOfBlock();
  const item = items.find((f) => Math.abs(f.spot.x - collider.x) < 1e-6 && Math.abs(f.spot.z - collider.z) < 1e-6);
  if (!item) throw new Error("item not found");

  // Fall sideways to a lamp's arm (the arm points along (sin rotY, cos rotY)), so the arm stays low.
  const dx = Math.cos(item.rotY);
  const dz = -Math.sin(item.rotY);

  const before = positions(world);
  const copies: Partial<Record<Surface, Float32Array>> = {};
  for (const s of SURFACES) if (before[s]) copies[s] = before[s].slice();
  const standing = itemVertices(before, item.ranges);
  const standingTop = Math.max(...standing.map((v) => v[1]));

  expect(world.fallenCount).toBe(0);
  expect(world.knockDown(collider, dx * 3, dz * 3)).toBe(true);
  expect(world.fallenCount).toBe(1);
  expect(world.collidersNear(collider.x, collider.z)).not.toContain(collider);
  expect(world.knockDown(collider, dx, dz)).toBe(false);
  expect(world.fallenCount).toBe(1);

  const after = positions(world);
  const lying = itemVertices(after, item.ranges);
  const top = Math.max(...lying.map((v) => v[1]));
  const along = lying.map((v) => v[0] * dx + v[2] * dz);
  const extent = Math.max(...along) - Math.min(...along);
  if (what === "pole") {
    expect(top).toBeLessThan(1.2);
    expect(extent).toBeGreaterThan(3);
  } else {
    expect(top).toBeLessThan(standingTop / 2);
    expect(extent).toBeGreaterThan(3);
  }

  // Nothing else in the block moved.
  for (const s of SURFACES) {
    const a = after[s];
    const b = copies[s];
    if (!a || !b) continue;
    const [first, end] = item.ranges[s];
    for (let i = 0; i < a.length; i += 1) {
      if (i >= first * 3 && i < end * 3) continue;
      if (a[i] !== b[i]) throw new Error(`${s} vertex value ${i} moved`);
    }
  }
}

describe("knocking down street trees and lamps", () => {
  it("lays a lamp post flat along the way the car was going and removes its outline", () => {
    knockAndCheck("pole");
  });

  it("lays a tree flat along the way the car was going and removes its outline", () => {
    knockAndCheck("tree");
  });

  it("finds a tree by its position when given a copy of its outline", () => {
    const { world, near } = city();
    const collider = pick(near, "tree");
    expect(world.knockDown({ ...collider }, 1, 0)).toBe(true);
    expect(world.fallenCount).toBe(1);
    if (collider.kind !== "circle") throw new Error("expected circle");
    expect(world.collidersNear(collider.x, collider.z).includes(collider)).toBe(false);
  });

  it("ignores outlines that are not a street tree or lamp", () => {
    const { world } = city();
    expect(world.knockDown({ kind: "circle", x: 12345.6, z: -9876.5, r: 0.2, what: "tree" }, 1, 0)).toBe(false);
    expect(world.fallenCount).toBe(0);
  });

  it("knocks over a park tree onto the lawn and removes its outline", () => {
    const [bi, bj] = FEATURED_PARKS[0]!;
    const world = new CityWorld(new THREE.Scene());
    const { x, z } = blockCentre(bi, bj);
    const plan = planBlock(SEED, bi, bj);
    const furniture = placeFurniture(SEED, plan);
    const index = furniture.findIndex((f) => f.spot.side === -1);
    const tree = furniture[index]!;
    const ranges = buildBlockGeometry(plan, furniture).furnitureRanges[index]!;
    const collider = world
      .collidersNear(x, z)
      .find((c) => c.kind === "circle" && Math.abs(c.x - tree.spot.x) < 1e-6 && Math.abs(c.z - tree.spot.z) < 1e-6);
    expect(collider).toBeDefined();
    expect(world.knockDown(collider!, 1, 0)).toBe(true);
    expect(world.collidersNear(x, z)).not.toContain(collider);
    const arrays: Partial<Record<Surface, Float32Array>> = {};
    for (const child of world.blockGroup(bi, bj)?.children ?? []) {
      if (child instanceof THREE.Mesh) {
        arrays[child.name as Surface] = (child.geometry.getAttribute("position") as THREE.BufferAttribute).array as Float32Array;
      }
    }
    const lying = itemVertices(arrays, ranges);
    // The foot of the trunk rests on the lawn, not sunk into it; the tree lies low.
    const foot = lying.filter((v) => Math.hypot(v[0] - (tree.spot.x - x), v[2] - (tree.spot.z - z)) < 0.6);
    expect(foot.length).toBeGreaterThan(0);
    expect(Math.min(...foot.map((v) => v[1]))).toBeGreaterThan(LOT_GROUND - 0.01);
    expect(Math.max(...lying.map((v) => v[1]))).toBeLessThan(6);
  });
});
