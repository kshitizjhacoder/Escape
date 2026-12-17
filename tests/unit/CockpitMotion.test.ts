import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import {
  approach,
  clampLookYaw,
  cockpitSway,
  lowPass,
} from "../../src/vehicle/CockpitMotion";

const c = GameConfig.cockpit;
const MAX_SPEED = GameConfig.vehicle.maxForwardSpeed;

describe("clampLookYaw", () => {
  it("keeps the look angle inside the cabin limits", () => {
    expect(clampLookYaw(10)).toBe(c.maxLookYaw);
    expect(clampLookYaw(-10)).toBe(-c.maxLookYaw);
  });

  it("leaves small angles unchanged", () => {
    expect(clampLookYaw(0.3)).toBe(0.3);
    expect(clampLookYaw(0)).toBe(0);
  });
});

describe("approach", () => {
  it("moves at most one step towards the target", () => {
    expect(approach(0, 1, 0.25)).toBeCloseTo(0.25, 12);
    expect(approach(0, -1, 0.25)).toBeCloseTo(-0.25, 12);
  });

  it("lands exactly on the target when it is within one step (no overshoot)", () => {
    expect(approach(0.9, 1, 0.25)).toBe(1);
    expect(approach(1, 0.9, 0.25)).toBe(0.9);
  });

  it("does nothing when already at the target", () => {
    expect(approach(0.5, 0.5, 0.1)).toBe(0.5);
  });
});

describe("lowPass", () => {
  it("moves towards the target and never passes it", () => {
    const next = lowPass(0, 10, 1 / 60, c.swayRate);
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThan(10);
  });

  it("gives the same result for the same elapsed time, however it is split", () => {
    const oneStep = lowPass(0, 10, 1, c.swayRate);
    let manySteps = 0;
    for (let i = 0; i < 100; i += 1) {
      manySteps = lowPass(manySteps, 10, 0.01, c.swayRate);
    }
    expect(manySteps).toBeCloseTo(oneStep, 6);
  });
});

describe("cockpitSway", () => {
  it("tilts the nose up when accelerating and down when braking", () => {
    expect(cockpitSway(10, 0, 10, MAX_SPEED).pitch).toBeGreaterThan(0);
    expect(cockpitSway(-10, 0, 10, MAX_SPEED).pitch).toBeLessThan(0);
  });

  it("keeps the pitch and roll within their limits, however large the inputs", () => {
    const extreme = cockpitSway(1000, 5, MAX_SPEED * 3, MAX_SPEED);
    expect(Math.abs(extreme.pitch)).toBeLessThanOrEqual(c.maxSwayPitch + 1e-12);
    expect(Math.abs(extreme.roll)).toBeLessThanOrEqual(c.maxSwayRoll + 1e-12);
  });

  it("does not lean the view when stopped", () => {
    expect(cockpitSway(0, 1, 0, MAX_SPEED).roll).toBe(0);
  });

  it("leans the view to the left in a right turn, and the opposite way in a left turn", () => {
    const right = cockpitSway(0, 1, MAX_SPEED, MAX_SPEED).roll;
    const left = cockpitSway(0, -1, MAX_SPEED, MAX_SPEED).roll;
    expect(right).toBeGreaterThan(0);
    expect(left).toBeCloseTo(-right, 12);
  });

  it("leans more at higher speed", () => {
    const slow = Math.abs(cockpitSway(0, 1, MAX_SPEED * 0.3, MAX_SPEED).roll);
    const fast = Math.abs(cockpitSway(0, 1, MAX_SPEED, MAX_SPEED).roll);
    expect(fast).toBeGreaterThan(slow);
  });
});
