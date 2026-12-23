import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import {
  bodyContact,
  bodyCorners,
  type Collider,
  circleContact,
  resolveCollisions,
} from "../../src/physics/Collision";
import { SPAWN_STATE } from "../../src/vehicle/PlayerVehicle";
import { NEUTRAL_INPUT, REST_STATE, stepVehicle, type VehicleState } from "../../src/vehicle/VehiclePhysics";
import { blockCentre, footprintOf, LOT_GROUND, planBlock, ROAD_HALF_WIDTH, BLOCK } from "../../src/world/CityLayout";
import { RING_Z } from "../../src/world/CityLimits";
import { CityWorld, LAMP_POST_RADIUS, streetFurniture, TREE_TRUNK_RADIUS } from "../../src/world/CityWorld";
import { GeometryBuilder } from "../../src/world/GeometryBuilder";
import { seededRandom } from "../../src/world/Random";

const DT = GameConfig.physicsStep;
const FULL_THROTTLE = { ...NEUTRAL_INPUT, throttle: 1 };

/** A wall across the street, 20 m ahead of a car at the origin facing -Z. */
const WALL_AHEAD: Collider = { kind: "box", minX: -10, maxX: 10, minZ: -22, maxZ: -20 };

function overlapsAnything(state: VehicleState, colliders: readonly Collider[]): boolean {
  return colliders.some((k) => bodyContact(state, k, 1e-3) !== null);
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

  it("is a 4 m car: the body is a 4.0 m by 1.9 m rectangle", () => {
    const { bodyLength, bodyWidth } = GameConfig.vehicle;
    expect(bodyLength).toBe(4);
    const corners = bodyCorners(REST_STATE);
    expect(corners).toHaveLength(4);
    const xs = corners.map((c) => c.x);
    const zs = corners.map((c) => c.z);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(bodyLength, 9);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(bodyWidth, 9);
    // Turned 90° right, the length lies along X.
    const turned = bodyCorners({ ...REST_STATE, heading: Math.PI / 2 });
    expect(Math.max(...turned.map((c) => c.x)) - Math.min(...turned.map((c) => c.x))).toBeCloseTo(bodyLength, 9);
  });

  it("covers the corners of the body, not only its middle (thin posts at each corner touch)", () => {
    const { bodyLength, bodyWidth } = GameConfig.vehicle;
    const L = bodyLength / 2;
    const W = bodyWidth / 2;
    for (const [a, s] of [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ] as const) {
      // Heading 0: forward is -Z, right is +X. A 5 cm post 3 cm inside each corner, then 3 cm outside it.
      const inside: Collider = { kind: "circle", x: s * (W - 0.08), z: -a * (L - 0.08), r: 0.05 };
      const outside: Collider = { kind: "circle", x: s * (W + 0.08), z: -a * (L + 0.08), r: 0.05 };
      expect(bodyContact(REST_STATE, inside), `${a},${s}`).not.toBeNull();
      expect(bodyContact(REST_STATE, outside), `${a},${s}`).toBeNull();
      // A building corner poking 5 cm into each corner of the car.
      const box: Collider = {
        kind: "box",
        minX: s > 0 ? W - 0.05 : -W - 3,
        maxX: s > 0 ? W + 3 : -W + 0.05,
        minZ: a > 0 ? -L - 3 : L - 0.05,
        maxZ: a > 0 ? -L + 0.05 : L + 3,
      };
      const c = bodyContact(REST_STATE, box);
      expect(c?.depth, `${a},${s}`).toBeCloseTo(0.05, 6);
    }
  });

  it("finds a box poking into a turned body (separating-axis test on the car's own axes)", () => {
    // Car turned 45°: its front-right corner reaches out along +X; a wall just inside that reach.
    const s: VehicleState = { ...REST_STATE, heading: Math.PI / 4 };
    const reach = Math.max(...bodyCorners(s).map((c) => c.x));
    const wall: Collider = { kind: "box", minX: reach - 0.1, maxX: reach + 5, minZ: -20, maxZ: 20 };
    const c = bodyContact(s, wall);
    expect(c?.nx).toBeCloseTo(-1, 9);
    expect(c?.depth).toBeCloseTo(0.1, 9);
    expect(bodyContact({ ...s, x: -0.2 }, wall)).toBeNull();
  });
});

describe("hitting things", () => {
  it("does nothing when nothing is touched", () => {
    const s = { ...REST_STATE, speed: 10 };
    const none = { state: s, hit: false, impact: 0, damage: 0, what: null, knockedDown: null, part: null, point: null };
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
    // The front bumper 10 cm into the wall.
    const into = WALL_AHEAD.kind === "box" ? WALL_AHEAD.maxZ + GameConfig.vehicle.bodyLength / 2 - 0.1 : 0;
    const touching: VehicleState = { ...REST_STATE, z: into, speed: 20 };
    const r = resolveCollisions(touching, [WALL_AHEAD]);
    expect(r.hit).toBe(true);
    expect(r.what).toBe("building");
    expect(r.part).toBe("front");
    // Square on: touched mid-bumper, and the car is not turned by it.
    expect(r.point?.x).toBeCloseTo(0, 6);
    expect(r.state.heading).toBeCloseTo(0, 9);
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

  it("reports a reversing hit as a rear hit, and stops the car", () => {
    const behind: Collider = { kind: "box", minX: -5, maxX: 5, minZ: 3, maxZ: 5 };
    let s: VehicleState = REST_STATE;
    let first: ReturnType<typeof resolveCollisions> | null = null;
    for (let i = 0; i < 240 && !first; i += 1) {
      const r = resolveCollisions(stepVehicle(s, { ...NEUTRAL_INPUT, brake: 1 }, DT), [behind]);
      if (r.hit) first = r;
      s = r.state;
    }
    expect(first?.part).toBe("rear");
    expect(first?.point?.z).toBeCloseTo(3, 1);
    expect(first?.state.speed).toBe(0);
  });

  it("reports which side was hit", () => {
    const post = (x: number, z: number): Collider => ({ kind: "circle", x, z, r: 0.2, what: "pole" });
    // Heading 0: the car's right is +X. Posts touching the middle of each side, and each end.
    expect(resolveCollisions(REST_STATE, [post(1.1, 0)]).part).toBe("right");
    expect(resolveCollisions(REST_STATE, [post(-1.1, 0)]).part).toBe("left");
    expect(resolveCollisions(REST_STATE, [post(0, -2.1)]).part).toBe("front");
    expect(resolveCollisions(REST_STATE, [post(0, 2.1)]).part).toBe("rear");
    // A rear corner counts as the rear.
    expect(resolveCollisions(REST_STATE, [post(-1.1, 2.0)]).part).toBe("rear");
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
    // All along the street, stopping short of the border walls that close it at both ends.
    for (let z = RING_Z - 2.5 * BLOCK; z >= -RING_Z + 2.5 * BLOCK; z -= BLOCK) {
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

  it("lets the car drive straight across the city in its lane without hitting anything", () => {
    const city = new CityWorld(new THREE.Scene());
    const end = RING_Z - 50;
    let s: VehicleState = { ...SPAWN_STATE, z: end };
    for (let i = 0; i < 90 / DT && s.z > -end; i += 1) {
      const r = resolveCollisions(stepVehicle(s, FULL_THROTTLE, DT), city.collidersNear(s.x, s.z));
      expect(r.hit).toBe(false);
      s = r.state;
    }
    expect(s.z).toBeLessThanOrEqual(-end);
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
