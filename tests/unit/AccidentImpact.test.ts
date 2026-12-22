import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import {
  CarHealth,
  DAMAGE_THRESHOLD,
  IMPACT_RULES,
  impactResponse,
  MAX_HEALTH,
} from "../../src/physics/AccidentImpact";
import { type Collider, resolveCollisions } from "../../src/physics/Collision";
import { NEUTRAL_INPUT, REST_STATE, stepVehicle, type VehicleState } from "../../src/vehicle/VehiclePhysics";

const DT = 1 / 60;
/** The car drives towards -Z; an obstacle ahead faces +Z (towards the car). */
const AHEAD = { nx: 0, nz: 1 } as const;
const fast: VehicleState = { ...REST_STATE, speed: 15 };

/** Drive straight on at full throttle into the colliders, as the game does (continuing contacts flagged). */
function driveInto(start: Collider[], seconds: number, from: VehicleState = { ...REST_STATE, speed: 15 }) {
  let colliders = [...start];
  let s = from;
  let touching = false;
  let damage = 0;
  let crashes = 0;
  let knocked = 0;
  for (let i = 0; i < seconds / DT; i += 1) {
    const r = resolveCollisions(stepVehicle(s, { ...NEUTRAL_INPUT, throttle: 1 }, DT), colliders, touching);
    if (r.hit && !touching) crashes += 1;
    if (r.knockedDown) {
      knocked += 1;
      colliders = colliders.filter((c) => c !== r.knockedDown);
    }
    damage += r.damage;
    touching = r.hit;
    s = r.state;
  }
  return { state: s, damage, crashes, knocked };
}

describe("crash rules", () => {
  it("stops the car dead against a building or another car", () => {
    for (const what of ["building", "car"] as const) {
      const r = impactResponse(fast, AHEAD.nx, AHEAD.nz, what, true);
      expect(r.stopped).toBe(true);
      expect(r.state.speed).toBe(0);
      expect(r.state.slide ?? 0).toBe(0);
      expect(r.impact).toBeCloseTo(15, 9);
    }
  });

  it("lets the car scrape along a wall it only brushes", () => {
    // Wall on the car's right, the car angled about 8° into it.
    const angled: VehicleState = { ...fast, heading: 0.14 };
    const r = impactResponse(angled, -1, 0, "building", true);
    expect(r.stopped).toBe(false);
    expect(r.state.speed).toBeGreaterThan(13);
  });

  it("knocks down a tree or a post hit hard, and keeps the car moving, slower", () => {
    for (const what of ["tree", "pole"] as const) {
      const r = impactResponse(fast, AHEAD.nx, AHEAD.nz, what, true);
      expect(r.breaks, what).toBe(true);
      expect(r.stopped, what).toBe(false);
      expect(r.state.speed, what).toBeGreaterThan(0);
      expect(r.state.speed, what).toBeLessThan(15);
    }
  });

  it("glances off a tree hit slowly, thrown to the side, without knocking it down", () => {
    const slow: VehicleState = { ...REST_STATE, speed: 6 };
    const r = impactResponse(slow, AHEAD.nx, AHEAD.nz, "tree", true);
    expect(r.breaks).toBe(false);
    expect(r.state.speed).toBeLessThan(6);
    expect(Math.abs(r.state.slide ?? 0)).toBeGreaterThan(0.3);
  });

  it("knocks a lamp post down more easily than a tree", () => {
    expect(IMPACT_RULES.pole.breaksAt).toBeLessThan(IMPACT_RULES.tree.breaksAt);
    expect(IMPACT_RULES.building.breaksAt).toBe(Infinity);
  });

  it("costs more speed and health to hit a tree than a lamp post", () => {
    const tree = impactResponse(fast, AHEAD.nx, AHEAD.nz, "tree", true);
    const pole = impactResponse(fast, AHEAD.nx, AHEAD.nz, "pole", true);
    expect(pole.state.speed).toBeGreaterThan(tree.state.speed);
    expect(tree.damage).toBeGreaterThan(pole.damage);
    expect(IMPACT_RULES.building.damagePerMs).toBeGreaterThan(IMPACT_RULES.tree.damagePerMs);
  });

  it("does more damage the harder the hit, and none for a gentle bump", () => {
    const at = (speed: number): number => impactResponse({ ...REST_STATE, speed }, 0, 1, "building", true).damage;
    expect(at(DAMAGE_THRESHOLD * 0.9)).toBe(0);
    expect(at(8)).toBeGreaterThan(0);
    expect(at(20)).toBeGreaterThan(at(8) * 2);
  });

  it("counts a crash once: staying against the obstacle does no more damage", () => {
    const again = impactResponse(fast, AHEAD.nx, AHEAD.nz, "tree", false);
    expect(again.damage).toBe(0);
  });

  it("does nothing when the car is moving away from the obstacle", () => {
    const reversing: VehicleState = { ...REST_STATE, speed: -3 };
    const r = impactResponse(reversing, AHEAD.nx, AHEAD.nz, "building", true);
    expect(r.state).toBe(reversing);
    expect(r.damage).toBe(0);
  });
});

describe("crashing in the world", () => {
  it("knocks over a lamp post hit head-on and drives on past it", () => {
    const post: Collider = { kind: "circle", x: 0, z: -12, r: 0.12, what: "pole" };
    const { state, crashes, damage, knocked } = driveInto([post], 3);
    expect(crashes).toBeGreaterThanOrEqual(1);
    expect(knocked).toBe(1);
    expect(damage).toBeGreaterThan(0);
    // Past the post, and never overlapping it.
    expect(state.z).toBeLessThan(-15);
    expect(state.speed).toBeGreaterThan(3);
  });

  it("knocks down a tree hit hard and drives on, losing more speed than with a post", () => {
    const tree: Collider = { kind: "circle", x: 0.3, z: -12, r: 0.25, what: "tree" };
    const post: Collider = { kind: "circle", x: 0.3, z: -12, r: 0.12, what: "pole" };
    const afterTree = driveInto([tree], 1.2);
    const afterPost = driveInto([post], 1.2);
    expect(afterTree.state.z).toBeLessThan(-12);
    expect(afterPost.state.speed).toBeGreaterThan(afterTree.state.speed);
  });

  it("stays stopped at a building wall even with the throttle held", () => {
    const wall: Collider = { kind: "box", minX: -20, maxX: 20, minZ: -16, maxZ: -12 };
    const { state, crashes } = driveInto([wall], 3);
    expect(crashes).toBe(1);
    // The front bumper (half the body length ahead of the centre) stays at the wall.
    expect(state.z - GameConfig.vehicle.bodyLength / 2).toBeGreaterThan(-12.01);
  });
});

describe("health", () => {
  it("starts full, goes down with damage, stops at zero and is wrecked there", () => {
    const h = new CarHealth();
    expect(h.health).toBe(MAX_HEALTH);
    expect(h.wrecked).toBe(false);
    h.apply(30);
    expect(h.health).toBe(70);
    expect(h.wear).toBeCloseTo(0.3, 9);
    h.apply(500);
    expect(h.health).toBe(0);
    expect(h.wrecked).toBe(true);
    h.reset();
    expect(h.health).toBe(MAX_HEALTH);
  });

  it("is wrecked after a few hard crashes into buildings", () => {
    const h = new CarHealth();
    let crashes = 0;
    while (!h.wrecked && crashes < 20) {
      h.apply(impactResponse({ ...REST_STATE, speed: 15 }, 0, 1, "building", true).damage);
      crashes += 1;
    }
    expect(crashes).toBeGreaterThanOrEqual(2);
    expect(crashes).toBeLessThanOrEqual(5);
  });
});
