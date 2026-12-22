import { describe, expect, it } from "vitest";
import {
  MAP_CAR_X,
  MAP_CAR_Y,
  MAP_INTERVAL_MS,
  MAP_SCALE,
  MapScreen,
  mapTransform,
  shouldRedraw,
} from "../../src/vehicle/MapScreen";

describe("mapTransform", () => {
  it("puts the car itself at its fixed screen spot", () => {
    const p = mapTransform(250, -40, 1.1, 250, -40);
    expect(p.x).toBeCloseTo(MAP_CAR_X);
    expect(p.y).toBeCloseTo(MAP_CAR_Y);
  });

  it("shows a point straight ahead directly above the car (heading 0 faces -Z)", () => {
    const p = mapTransform(0, 0, 0, 0, -10);
    expect(p.x).toBeCloseTo(MAP_CAR_X);
    expect(p.y).toBeCloseTo(MAP_CAR_Y - 10 * MAP_SCALE);
  });

  it("shows a point to the car's right to the right of the car", () => {
    const p = mapTransform(0, 0, 0, 10, 0);
    expect(p.x).toBeCloseTo(MAP_CAR_X + 10 * MAP_SCALE);
    expect(p.y).toBeCloseTo(MAP_CAR_Y);
  });

  it("turns with the car: facing +X, a point at +X is straight ahead", () => {
    const ahead = mapTransform(5, 5, Math.PI / 2, 25, 5);
    expect(ahead.x).toBeCloseTo(MAP_CAR_X);
    expect(ahead.y).toBeCloseTo(MAP_CAR_Y - 20 * MAP_SCALE);
    // Facing +X, the car's right is +Z.
    const right = mapTransform(5, 5, Math.PI / 2, 5, 25);
    expect(right.x).toBeCloseTo(MAP_CAR_X + 20 * MAP_SCALE);
    expect(right.y).toBeCloseTo(MAP_CAR_Y);
  });

  it("works for any heading: a point along the forward vector is above the car", () => {
    const h = -0.7;
    const p = mapTransform(10, 20, h, 10 + 30 * Math.sin(h), 20 - 30 * Math.cos(h));
    expect(p.x).toBeCloseTo(MAP_CAR_X);
    expect(p.y).toBeCloseTo(MAP_CAR_Y - 30 * MAP_SCALE);
  });

  it("uses 0.9 pixels per metre", () => {
    expect(MAP_SCALE).toBe(0.9);
    const p = mapTransform(0, 0, 0, 0, -100);
    expect(MAP_CAR_Y - p.y).toBeCloseTo(90);
  });
});

describe("shouldRedraw", () => {
  const last = { x: 0, z: 0, heading: 0, time: 1000 };

  it("always draws the first time", () => {
    expect(shouldRedraw(null, 0, 0, 0, 0)).toBe(true);
  });

  it("waits at least the interval between draws", () => {
    expect(shouldRedraw(last, 50, 0, 0, 1000 + MAP_INTERVAL_MS - 1)).toBe(false);
    expect(shouldRedraw(last, 50, 0, 0, 1000 + MAP_INTERVAL_MS)).toBe(true);
  });

  it("skips the draw when the car has hardly moved or turned", () => {
    expect(shouldRedraw(last, 0.3, 0.3, 0.01, 5000)).toBe(false);
  });

  it("redraws after moving more than half a metre", () => {
    expect(shouldRedraw(last, 0, -0.6, 0, 5000)).toBe(true);
  });

  it("redraws after turning more than 0.02 rad, also across ±π", () => {
    expect(shouldRedraw(last, 0, 0, 0.03, 5000)).toBe(true);
    const nearPi = { ...last, heading: Math.PI - 0.005 };
    expect(shouldRedraw(nearPi, 0, 0, -Math.PI + 0.005, 5000)).toBe(false);
  });
});

describe("MapScreen without a browser", () => {
  it("has no texture and never draws, without throwing", () => {
    const map = new MapScreen(1234);
    expect(map.texture).toBeNull();
    expect(map.update(0, 0, 0, 0)).toBe(false);
    expect(map.update(100, -50, 1, 500)).toBe(false);
  });
});
