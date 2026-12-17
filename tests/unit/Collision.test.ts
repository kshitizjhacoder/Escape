import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import {
  bodyCircles,
  type Collider,
  circleContact,
  resolveCollisions,
} from "../../src/physics/Collision";
import { SPAWN_STATE } from "../../src/vehicle/PlayerVehicle";
import { NEUTRAL_INPUT, REST_STATE, stepVehicle, type VehicleState } from "../../src/vehicle/VehiclePhysics";
import { blockCentre, footprintOf, LOT_GROUND, planBlock, ROAD_HALF_WIDTH, BLOCK } from "../../src/world/CityLayout";
import { CityWorld, LAMP_POST_RADIUS, streetFurniture, TREE_TRUNK_RADIUS } from "../../src/world/CityWorld";
import { GeometryBuilder } from "../../src/world/GeometryBuilder";
import { seededRandom } from "../../src/world/Random";

const DT = GameConfig.physicsStep;
const FULL_THROTTLE = { ...NEUTRAL_INPUT, throttle: 1 };

/** A wall across the street, 20 m ahead of a car at the origin facing -Z. */
const WALL_AHEAD: Collider = { kind: "box", minX: -10, maxX: 10, minZ: -22, maxZ: -20 };

function overlapsAnything(state: VehicleState, colliders: readonly Collider[]): boolean {
  return bodyCircles(state).some((c) => colliders.some((k) => circleContact(c.x, c.z, c.r - 1e-3, k) !== null));
}

function drive(state: VehicleState, colliders: readonly Collider[], seconds: number, input = FULL_THROTTLE) {
  let s = state;
  let hits = 0;
  let worstOverlap = false;
  for (let i = 0; i < Math.round(seconds / DT); i += 1) {
    const r = resolveCollisions(stepVehicle(s, input, DT), colliders);
    if (r.hit) hits += 1;
    s = r.state;
    worstOverlap ||= overlapsAnything(s, colliders);
  }
  return { state: s, hits, worstOverlap };
}

describe("contact tests", () => {
  it("finds a circle touching the side of a box, and pushes it straight out", () => {
    const box: Collider = { kind: "box", minX: 0, maxX: 4, minZ: 0, maxZ: 4 };
    expect(circleContact(-2, 2, 1, box)).toBeNull();
    const c = circleContact(-0.5, 2, 1, box);
    expect(c?.nx).toBeCloseTo(-1, 9);
    expect(c?.nz).toBeCloseTo(0, 9);
    expect(c?.depth).toBeCloseTo(0.5, 9);
  });

  it("pushes out diagonally at a corner", () => {
    const box: Collider = { kind: "box", minX: 0, maxX: 4, minZ: 0, maxZ: 4 };
    const c = circleContact(-0.5, -0.5, 1, box);
    expect(c?.nx).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(c?.nz).toBeCloseTo(-Math.SQRT1_2, 6);
  });

  it("gets a circle whose centre is inside a box out through the nearest side", () => {
    const box: Collider = { kind: "box", minX: 0, maxX: 10, minZ: 0, maxZ: 4 };
    const c = circleContact(5, 3.5, 1, box);
    expect(c).toMatchObject({ nx: 0, nz: 1 });
    expect(c?.depth).toBeCloseTo(1.5, 9);
  });

  it("finds two circles touching", () => {
    const post: Collider = { kind: "circle", x: 0, z: 0, r: 0.2 };
    expect(circleContact(2, 0, 1, post)).toBeNull();
    const c = circleContact(1, 0, 1, post);
    expect(c?.nx).toBeCloseTo(1, 9);
    expect(c?.depth).toBeCloseTo(0.2, 9);
  });

  it("covers the car's body, front to back, with three circles", () => {
    const circles = bodyCircles(REST_STATE);
    expect(circles).toHaveLength(3);
    const { bodyLength, bodyWidth } = GameConfig.vehicle;
    const front = Math.min(...circles.map((c) => c.z - c.r));
    const back = Math.max(...circles.map((c) => c.z + c.r));
    expect(back - front).toBeCloseTo(bodyLength, 9);
    expect(circles[0]?.r).toBeCloseTo(bodyWidth / 2, 9);
  });
});

describe("hitting things", () => {
  it("does nothing when nothing is touched", () => {
    const s = { ...REST_STATE, speed: 10 };
    const none = { state: s, hit: false, impact: 0, damage: 0, what: null, knockedDown: null };
    expect(resolveCollisions(s, [WALL_AHEAD])).toEqual(none);
    expect(resolveCollisions(s, [])).toEqual(none);
  });

  it("stops the car at a wall at full throttle: it never goes through", () => {
    const { state, hits, worstOverlap } = drive(REST_STATE, [WALL_AHEAD], 6);
    expect(hits).toBeGreaterThan(0);
    expect(worstOverlap).toBe(false);
    // The front of the car stays in front of the wall.
    expect(state.z - GameConfig.vehicle.bodyLength / 2).toBeGreaterThan(WALL_AHEAD.kind === "box" ? WALL_AHEAD.maxZ - 0.01 : 0);
    expect(Math.abs(state.speed)).toBeLessThan(3);
  });

  it("stops dead on a head-on hit into a building, and takes damage", () => {
    const touching: VehicleState = { ...REST_STATE, z: WALL_AHEAD.kind === "box" ? WALL_AHEAD.maxZ + 2.1 : 0, speed: 20 };
    const r = resolveCollisions(touching, [WALL_AHEAD]);
    expect(r.hit).toBe(true);
    expect(r.what).toBe("building");
    expect(r.state.speed).toBe(0);
    expect(r.impact).toBeGreaterThan(15);
    expect(r.damage).toBeGreaterThan(40);
  });

  it("slides along a wall on a glancing hit, keeping most of its speed", () => {
    // A long wall on the car's right; the car is angled 10° into it.
    const wall: Collider = { kind: "box", minX: 0.9, maxX: 3, minZ: -200, maxZ: 200 };
    const s: VehicleState = { x: 0, z: 0, heading: 0.17, speed: 20 };
    const r = resolveCollisions(s, [wall]);
    expect(r.hit).toBe(true);
    expect(r.state.speed).toBeGreaterThan(15);
    expect(r.state.x).toBeLessThan(0);
  });

  it("stops a reversing car at a wall behind it", () => {
    const behind: Collider = { kind: "box", minX: -5, maxX: 5, minZ: 3, maxZ: 5 };
    const { state, worstOverlap } = drive(REST_STATE, [behind], 4, { ...NEUTRAL_INPUT, brake: 1 });
    expect(worstOverlap).toBe(false);
    expect(state.z + GameConfig.vehicle.bodyLength / 2).toBeLessThan(3.01);
  });

  it("stops at a lamp post and a tree trunk", () => {
    for (const r of [LAMP_POST_RADIUS, TREE_TRUNK_RADIUS]) {
      const post: Collider = { kind: "circle", x: 0, z: -15, r };
      const { state, hits } = drive(REST_STATE, [post], 5);
      expect(hits).toBeGreaterThan(0);
      expect(state.z).toBeGreaterThan(-15);
    }
  });
});

describe("what is solid", () => {
  it("makes walls, pillars and posts solid, but not awnings, balconies, kerbs or slabs", () => {
    const b = new GeometryBuilder();
    b.box(0, 0, 0, 10, 8, 10, 0xffffff); // a building
    b.cylinder(20, 0, 0, 0.3, 0.3, 4, 0xffffff); // a column
    b.box(0, 2.8, 6, 10, 0.12, 1.6, 0xffffff); // an awning
    b.box(0, 3, 6, 2.6, 0.15, 1.2, 0xffffff); // a balcony
    b.box(30, 0, 0, 10, 0.06, 10, 0xffffff); // a forecourt slab
    b.box(40, 0, 0, 1.6, 0.2, 0.8, 0xffffff); // a front step
    expect(b.colliders).toHaveLength(2);
    expect(b.colliders[0]).toMatchObject({ kind: "box", minX: -5, maxX: 5 });
    expect(b.colliders[1]).toMatchObject({ kind: "circle", x: 20, r: 0.3 });
  });

  it("turns solid outlines with the building", () => {
    const b = new GeometryBuilder();
    b.place(100, 0, 0, Math.PI / 2);
    b.box(0, 0, 0, 10, 8, 4, 0xffffff);
    const c = b.colliders[0];
    expect(c?.kind).toBe("box");
    if (c?.kind !== "box") return;
    expect(c.maxX - c.minX).toBeCloseTo(4, 9);
    expect(c.maxZ - c.minZ).toBeCloseTo(10, 9);
  });

  it("gives every building in a block something solid inside its lot", () => {
    for (const [bi, bj] of [
      [0, 0],
      [-1, 0],
      [5, -9],
      [-7, 14],
      [12, 3],
    ] as const) {
      for (const lot of planBlock(GameConfig.world.citySeed, bi, bj).lots) {
        const b = new GeometryBuilder();
        b.place(lot.x, LOT_GROUND, lot.z, lot.rotY);
        lot.design.build({ b, w: lot.width, d: lot.depth, random: seededRandom(lot.seed) });
        expect(b.colliders.length, lot.design.name).toBeGreaterThan(0);
        const r = footprintOf(lot);
        for (const c of b.colliders) {
          const [x, z] = c.kind === "box" ? [(c.minX + c.maxX) / 2, (c.minZ + c.maxZ) / 2] : [c.x, c.z];
          expect(x).toBeGreaterThanOrEqual(r.minX - 1e-6);
          expect(x).toBeLessThanOrEqual(r.maxX + 1e-6);
          expect(z).toBeGreaterThanOrEqual(r.minZ - 1e-6);
          expect(z).toBeLessThanOrEqual(r.maxZ + 1e-6);
        }
      }
    }
  });
});

describe("the city is solid", () => {
  it("has every street tree and lamp solid, on the sidewalk, clear of the road", () => {
    const { x, z } = blockCentre(0, 0);
    const spots = streetFurniture(x, z);
    expect(spots.filter((s) => s.kind === "tree").length).toBeGreaterThan(8);
    expect(spots.filter((s) => s.kind === "lamp").length).toBeGreaterThan(8);
    const city = new CityWorld(new THREE.Scene());
    const near = city.collidersNear(x, z);
    for (const s of spots) {
      expect(near.some((c) => c.kind === "circle" && c.x === s.x && c.z === s.z)).toBe(true);
    }
  });

  it("keeps the street clear: nothing solid sits on the road", () => {
    const city = new CityWorld(new THREE.Scene());
    for (let z = 0; z > -2000; z -= BLOCK) {
      for (const c of city.collidersNear(-1.75, z)) {
        // Distance from the street along Z at x = 0, and from the cross streets along X.
        const [x0, x1, z0, z1] = c.kind === "box" ? [c.minX, c.maxX, c.minZ, c.maxZ] : [c.x - c.r, c.x + c.r, c.z - c.r, c.z + c.r];
        const nearestStreetX = Math.round(((x0 + x1) / 2) / BLOCK) * BLOCK;
        const clearOfStreetX = x0 >= nearestStreetX + ROAD_HALF_WIDTH || x1 <= nearestStreetX - ROAD_HALF_WIDTH;
        const nearestStreetZ = (Math.round(((z0 + z1) / 2) / BLOCK - 0.5) + 0.5) * BLOCK;
        const clearOfStreetZ = z0 >= nearestStreetZ + ROAD_HALF_WIDTH || z1 <= nearestStreetZ - ROAD_HALF_WIDTH;
        expect(clearOfStreetX && clearOfStreetZ).toBe(true);
      }
    }
  });

  it("lets the car drive 2 km straight down its lane without hitting anything", () => {
    const city = new CityWorld(new THREE.Scene());
    let s: VehicleState = SPAWN_STATE;
    for (let i = 0; i < 90 / DT && s.z > -2000; i += 1) {
      const r = resolveCollisions(stepVehicle(s, FULL_THROTTLE, DT), city.collidersNear(s.x, s.z));
      expect(r.hit).toBe(false);
      s = r.state;
    }
    expect(s.z).toBeLessThan(-2000);
  });

  it("stops the car when it turns off the road into the buildings", () => {
    const city = new CityWorld(new THREE.Scene());
    let s: VehicleState = SPAWN_STATE;
    let hits = 0;
    let minX = 0;
    // Full throttle with the wheel hard left: the car leaves the road towards -X.
    for (let i = 0; i < 6 / DT; i += 1) {
      const near = city.collidersNear(s.x, s.z);
      const r = resolveCollisions(stepVehicle(s, { ...FULL_THROTTLE, steer: -1 }, DT), near);
      if (r.hit) hits += 1;
      s = r.state;
      minX = Math.min(minX, s.x);
      expect(overlapsAnything(s, near)).toBe(false);
    }
    expect(hits).toBeGreaterThan(0);
    // Downtown buildings stand side by side with gaps narrower than the car, at most 2.5 m
    // setback plus 2.5 m recess behind the sidewalk (14 m from the street centre): the car
    // stops against them and never gets into the block.
    expect(minX).toBeGreaterThan(-(ROAD_HALF_WIDTH + GameConfig.world.sidewalkWidth + 5));
  });
});
