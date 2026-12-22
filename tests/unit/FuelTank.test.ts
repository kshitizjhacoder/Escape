import { describe, expect, it } from "vitest";
import { burnRate, FUEL, FuelTank } from "../../src/vehicle/FuelTank";

/** Seconds until a full tank is empty at a steady load, burned in 1/60 s steps. */
function secondsToEmpty(rpm: number, throttle: number): number {
  const tank = new FuelTank();
  let steps = 0;
  while (!tank.empty && steps < 60 * 60 * 60 * 3) {
    tank.burn(1 / 60, rpm, throttle, true);
    steps += 1;
  }
  return steps / 60;
}

describe("FuelTank", () => {
  it("starts full and clamps its starting level", () => {
    expect(new FuelTank().fraction).toBe(1);
    expect(new FuelTank(2).fraction).toBe(1);
    expect(new FuelTank(-1).fraction).toBe(0);
    expect(new FuelTank(0.5).fraction).toBe(0.5);
  });

  it("lasts about 8 minutes of hard driving", () => {
    const seconds = secondsToEmpty(1, 1);
    expect(seconds).toBeGreaterThan(7.5 * 60);
    expect(seconds).toBeLessThan(8.5 * 60);
  });

  it("lasts much longer idling than driving hard", () => {
    expect(burnRate(0, 0)).toBeCloseTo(FUEL.idlePerSecond, 12);
    expect(burnRate(1, 1)).toBeCloseTo(FUEL.hardPerSecond, 12);
    expect(burnRate(1, 1) / burnRate(0, 0)).toBeGreaterThan(10);
    const idle = new FuelTank();
    idle.burn(60, 0.1, 0, true);
    expect(idle.fraction).toBeGreaterThan(0.98);
  });

  it("burns more with more throttle and more revs", () => {
    expect(burnRate(0.5, 0)).toBeGreaterThan(burnRate(0, 0));
    expect(burnRate(0.5, 0.5)).toBeGreaterThan(burnRate(0.5, 0));
    expect(burnRate(1, 0.5)).toBeGreaterThan(burnRate(0.5, 0.5));
    // Out-of-range input is clamped, never negative or above the hard rate.
    expect(burnRate(5, 5)).toBeCloseTo(FUEL.hardPerSecond, 12);
    expect(burnRate(-1, Number.NaN)).toBeCloseTo(FUEL.idlePerSecond, 12);
  });

  it("burns nothing while the engine is off, or for zero or bad time steps", () => {
    const tank = new FuelTank();
    tank.burn(100, 1, 1, false);
    tank.burn(0, 1, 1, true);
    tank.burn(-5, 1, 1, true);
    tank.burn(Number.NaN, 1, 1, true);
    expect(tank.fraction).toBe(1);
  });

  it("warns when low and stops at empty", () => {
    const tank = new FuelTank(0.16);
    expect(tank.low).toBe(false);
    tank.burn(10, 1, 1, true);
    expect(tank.low).toBe(true);
    expect(tank.empty).toBe(false);
    tank.burn(1000, 1, 1, true);
    expect(tank.fraction).toBe(0);
    expect(tank.empty).toBe(true);
  });

  it("refills to full", () => {
    const tank = new FuelTank(0);
    tank.refill();
    expect(tank.fraction).toBe(1);
    expect(tank.empty).toBe(false);
    expect(tank.low).toBe(false);
  });
});
