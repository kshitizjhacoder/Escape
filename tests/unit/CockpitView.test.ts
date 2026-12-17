import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import { Cockpit } from "../../src/vehicle/Cockpit";

/**
 * Checks that the cockpit does not block the driver's view of the road.
 * Rays are cast from the driver's eyes. Angles are measured from straight ahead (-Z):
 * `down` is degrees below the horizon, `side` is degrees to the right.
 */

const DEG = Math.PI / 180;
const c = GameConfig.cockpit;

function buildCockpit(steer = 0): THREE.Group {
  const car = new THREE.Group();
  const cockpit = new Cockpit();
  cockpit.setSteer(steer);
  car.add(cockpit.group);
  car.updateMatrixWorld(true);
  return car;
}

function rayHitsCockpit(car: THREE.Group, downDeg: number, sideDeg: number): boolean {
  const eye = new THREE.Vector3(0, c.eyeHeight, c.eyeForward);
  const down = downDeg * DEG;
  const side = sideDeg * DEG;
  const direction = new THREE.Vector3(
    Math.sin(side) * Math.cos(down),
    -Math.sin(down),
    -Math.cos(side) * Math.cos(down),
  ).normalize();
  const ray = new THREE.Raycaster(eye, direction, 0, 50);
  return ray.intersectObject(car, true).length > 0;
}

describe("cockpit view", () => {
  const sides = [-30, -20, -10, 0, 10, 20, 30];
  const downs = [-10, -5, 0, 2, 4, 6, 8];

  it("keeps the road ahead clear from 10 degrees above the horizon to 8 degrees below, across ±30 degrees", () => {
    const car = buildCockpit();
    const blocked: string[] = [];
    for (const side of sides) {
      for (const down of downs) {
        if (rayHitsCockpit(car, down, side)) {
          blocked.push(`side ${side}°, down ${down}°`);
        }
      }
    }
    expect(blocked).toEqual([]);
  });

  it("keeps the view clear with the steering wheel at full lock", () => {
    for (const steer of [-1, 1]) {
      const car = buildCockpit(steer);
      for (const side of sides) {
        for (const down of downs) {
          expect(rayHitsCockpit(car, down, side)).toBe(false);
        }
      }
    }
  });

  it("shows the dashboard or wheel in the lower part of the view", () => {
    const car = buildCockpit();
    expect(rayHitsCockpit(car, 30, 0)).toBe(true);
  });

  it("shows the bonnet just below the clear band, so the driver can see the car's front", () => {
    const car = buildCockpit();
    expect(rayHitsCockpit(car, 14, 0)).toBe(true);
  });

  it("uses a resting camera tilt that looks only slightly down", () => {
    expect(c.basePitch).toBeLessThanOrEqual(0);
    expect(c.basePitch).toBeGreaterThan(-0.15);
  });
});
