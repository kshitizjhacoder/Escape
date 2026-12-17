import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import { SPAWN_STATE } from "../../src/vehicle/PlayerVehicle";
import {
  DASH_PERIOD,
  EDGE_LINE_X,
  POST_SPACING,
  ROAD_HALF_WIDTH,
  SCENERY_CLEARANCE,
  snapToPeriod,
  TestWorld,
  treePlacements,
} from "../../src/world/TestWorld";

const w = GameConfig.world;

describe("endless road", () => {
  it("always reaches past the fog, ahead and behind, wherever the car is", () => {
    const world = new TestWorld(new THREE.Scene());
    for (const z of [0, -1, -119.9, -120.1, -239, -5000.5, -123456.7, 250, 99999]) {
      world.update(0, z);
      const [start, end] = world.roadExtent;
      expect(start, `behind at z=${z}`).toBeLessThan(z - w.fogFar);
      expect(end, `ahead at z=${z}`).toBeGreaterThan(z + w.fogFar);
    }
  });

  it("moves the scenery only in whole repeats, so markings and posts never jump", () => {
    expect(w.sceneryPeriod % DASH_PERIOD).toBe(0);
    expect(w.sceneryPeriod % POST_SPACING).toBe(0);
    expect(((w.sceneryHalfLength * 2) / w.sceneryPeriod) % 1).toBe(0);
    const world = new TestWorld(new THREE.Scene());
    for (const z of [-17, -133, -9999]) {
      world.update(0, z);
      expect(Math.abs(world.sceneryZ % w.sceneryPeriod)).toBe(0);
    }
  });

  it("snaps to the nearest whole period", () => {
    expect(snapToPeriod(0, 240)).toBe(0);
    expect(snapToPeriod(-119, 240)).toBeCloseTo(0, 10);
    expect(snapToPeriod(-121, 240)).toBe(-240);
    expect(snapToPeriod(500, 240)).toBe(480);
  });

  it("hides the far end with fog in the sky colour", () => {
    const scene = new THREE.Scene();
    new TestWorld(scene);
    expect(scene.fog).toBeInstanceOf(THREE.Fog);
    const fog = scene.fog as THREE.Fog;
    expect(fog.far).toBe(w.fogFar);
    expect(fog.color.getHex()).toBe(new THREE.Color(w.skyColor).getHex());
  });
});

describe("driving on the left", () => {
  it("starts the car in the centre of the left lane", () => {
    // The car faces -Z, so its left is -X.
    expect(SPAWN_STATE.x).toBeCloseTo(-w.laneWidth / 2, 6);
    expect(SPAWN_STATE).toMatchObject({ z: 0, heading: 0, speed: 0 });
  });

  it("has two lanes inside the edge lines and a shoulder outside them", () => {
    expect(EDGE_LINE_X).toBeGreaterThan(w.laneWidth);
    expect(ROAD_HALF_WIDTH).toBeGreaterThan(EDGE_LINE_X);
  });
});

describe("roadside", () => {
  it("keeps every tree clear of the road and verge", () => {
    for (const p of treePlacements(200, 7)) {
      expect(Math.abs(p.x)).toBeGreaterThanOrEqual(SCENERY_CLEARANCE);
      expect(Math.abs(p.z)).toBeLessThanOrEqual(w.sceneryPeriod / 2);
    }
  });

  it("puts trees on both sides of the road", () => {
    const trees = treePlacements(70, 7);
    expect(trees.some((p) => p.x < 0)).toBe(true);
    expect(trees.some((p) => p.x > 0)).toBe(true);
  });

  it("gives the same roadside on every load", () => {
    expect(treePlacements(20, 7)).toEqual(treePlacements(20, 7));
  });
});
