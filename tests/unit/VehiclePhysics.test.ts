import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import {
  NEUTRAL_INPUT,
  REST_STATE,
  stepVehicle,
  type VehicleInput,
  type VehicleState,
} from "../../src/vehicle/VehiclePhysics";
import { GROUND_GRIP } from "../../src/vehicle/GroundGrip";
import type { Ground } from "../../src/world/Ground";

const DT = 1 / 60;
const c = GameConfig.vehicle;

function run(
  state: VehicleState,
  input: VehicleInput,
  seconds: number,
  dt = DT,
): VehicleState {
  let s = state;
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i += 1) {
    s = stepVehicle(s, input, dt);
  }
  return s;
}

const FULL_THROTTLE: VehicleInput = { ...NEUTRAL_INPUT, throttle: 1 };
const FULL_BRAKE: VehicleInput = { ...NEUTRAL_INPUT, brake: 1 };

describe("stepVehicle: acceleration and speed limits", () => {
  it("stays still with no input", () => {
    const s = run(REST_STATE, NEUTRAL_INPUT, 2);
    expect(s.speed).toBe(0);
    expect(s.x).toBe(0);
    expect(s.z).toBe(0);
  });

  it("speeds up with full throttle", () => {
    const s = run(REST_STATE, FULL_THROTTLE, 1);
    expect(s.speed).toBeGreaterThan(5);
  });

  it("never goes faster than the forward top speed", () => {
    const s = run(REST_STATE, FULL_THROTTLE, 60);
    expect(s.speed).toBeLessThanOrEqual(c.maxForwardSpeed + 1e-9);
  });

  it("approaches a high terminal speed where drag balances engine force (above 85% of top speed)", () => {
    // Drag and rolling resistance balance the fading engine force below the nominal top speed.
    // That is expected for this model; tune dragCoefficient if the car should reach top speed.
    const s = run(REST_STATE, FULL_THROTTLE, 60);
    expect(s.speed).toBeGreaterThan(c.maxForwardSpeed * 0.85);
  });

  it("moves forward into -Z when heading is 0", () => {
    const s = run(REST_STATE, FULL_THROTTLE, 2);
    expect(s.z).toBeLessThan(0);
    expect(Math.abs(s.x)).toBeLessThan(1e-9);
  });
});

describe("stepVehicle: braking and reverse", () => {
  it("brakes a moving car to a stop within a few seconds", () => {
    let s = run(REST_STATE, FULL_THROTTLE, 5);
    let seconds = 0;
    while (s.speed > 0 && seconds < 10) {
      s = stepVehicle(s, FULL_BRAKE, DT);
      seconds += DT;
    }
    expect(s.speed).toBe(0);
    expect(seconds).toBeLessThan(5);
  });

  it("does not stop instantly: braking takes time", () => {
    const moving = run(REST_STATE, FULL_THROTTLE, 5);
    const afterOneStep = stepVehicle(moving, FULL_BRAKE, DT);
    expect(afterOneStep.speed).toBeGreaterThan(0);
    expect(afterOneStep.speed).toBeLessThan(moving.speed);
  });

  it("brake at rest reverses, up to the reverse top speed", () => {
    const s = run(REST_STATE, FULL_BRAKE, 30);
    expect(s.speed).toBeLessThan(0);
    expect(s.speed).toBeGreaterThanOrEqual(-c.maxReverseSpeed - 1e-9);
    expect(s.z).toBeGreaterThan(0);
  });

  it("throttle while reversing brakes the car", () => {
    const reversing = run(REST_STATE, FULL_BRAKE, 2);
    const braked = stepVehicle(reversing, FULL_THROTTLE, DT);
    expect(braked.speed).toBeGreaterThan(reversing.speed);
  });
});

describe("stepVehicle: resistance", () => {
  it("coasts to a stop without input", () => {
    const moving = run(REST_STATE, FULL_THROTTLE, 5);
    const coasting = run(moving, NEUTRAL_INPUT, 60);
    expect(coasting.speed).toBe(0);
  });

  it("does not let rolling resistance reverse the car", () => {
    const slow: VehicleState = { ...REST_STATE, speed: 0.1 };
    const s = stepVehicle(slow, NEUTRAL_INPUT, DT);
    expect(s.speed).toBeGreaterThanOrEqual(0);
    expect(s.speed).toBeLessThan(slow.speed);
  });

  it("stops a car creeping at a very low speed (no endless drift)", () => {
    const creeping: VehicleState = { ...REST_STATE, speed: 0.01 };
    const s = run(creeping, NEUTRAL_INPUT, 1);
    expect(s.speed).toBe(0);
  });

  it("handbrake slows the car faster than coasting", () => {
    const moving = run(REST_STATE, FULL_THROTTLE, 5);
    const coast = stepVehicle(moving, NEUTRAL_INPUT, DT);
    const handbrake = stepVehicle(moving, { ...NEUTRAL_INPUT, handbrake: true }, DT);
    expect(handbrake.speed).toBeLessThan(coast.speed);
  });
});

describe("stepVehicle: steering", () => {
  const cruising = run(REST_STATE, FULL_THROTTLE, 3);

  it("turns right (heading increases, car moves towards +X) when steering right", () => {
    const s = run(cruising, { ...NEUTRAL_INPUT, throttle: 0.5, steer: 1 }, 1);
    expect(s.heading).toBeGreaterThan(cruising.heading);
    expect(s.x).toBeGreaterThan(cruising.x);
  });

  it("turns left when steering left", () => {
    const s = run(cruising, { ...NEUTRAL_INPUT, throttle: 0.5, steer: -1 }, 1);
    expect(s.heading).toBeLessThan(cruising.heading);
    expect(s.x).toBeLessThan(cruising.x);
  });

  it("does not turn when stopped", () => {
    const s = run(REST_STATE, { ...NEUTRAL_INPUT, steer: 1 }, 1);
    expect(s.heading).toBe(0);
  });

  it("follows a wider curve at high speed than at low speed (less sharp per metre travelled)", () => {
    // Curvature = heading change per metre travelled.
    const curvatureAt = (speed: number): number => {
      const start: VehicleState = { ...REST_STATE, speed };
      const next = stepVehicle(start, { ...NEUTRAL_INPUT, steer: 1 }, DT);
      const metres = speed * DT;
      return (next.heading - start.heading) / metres;
    };
    expect(curvatureAt(30)).toBeLessThan(curvatureAt(5));
  });

  it("never turns harder than the tyre grip limit allows, at any speed", () => {
    for (const speed of [3, 8, 15, 25, 33]) {
      const start: VehicleState = { ...REST_STATE, speed };
      const next = stepVehicle(start, { ...NEUTRAL_INPUT, steer: 1 }, DT);
      const yawRate = (next.heading - start.heading) / DT;
      const lateralAccel = Math.abs(speed * yawRate);
      expect(lateralAccel).toBeLessThanOrEqual(c.maxLateralAccel + 1e-9);
    }
  });

  it("turns a reasonable amount at city speed: under 30 degrees in 0.4 s at 15 m/s", () => {
    const start: VehicleState = { ...REST_STATE, speed: 15 };
    const after = run(start, { ...NEUTRAL_INPUT, throttle: 0.3, steer: 1 }, 0.4);
    expect(after.heading).toBeGreaterThan(0);
    expect(after.heading).toBeLessThan(30 * (Math.PI / 180));
  });

  it("handbrake turns the car more sharply while moving", () => {
    const steerInput: VehicleInput = { ...NEUTRAL_INPUT, steer: 1 };
    const normal = stepVehicle(cruising, steerInput, DT).heading;
    const drift = stepVehicle(cruising, { ...steerInput, handbrake: true }, DT).heading;
    expect(drift).toBeGreaterThan(normal);
  });
});

describe("stepVehicle: frame-rate independence and input handling", () => {
  it("gives nearly the same result at 60 Hz and 120 Hz for the same drive", () => {
    const at60 = run(REST_STATE, { ...NEUTRAL_INPUT, throttle: 1, steer: 0.3 }, 3, 1 / 60);
    const at120 = run(REST_STATE, { ...NEUTRAL_INPUT, throttle: 1, steer: 0.3 }, 3, 1 / 120);
    expect(Math.abs(at60.speed - at120.speed) / at60.speed).toBeLessThan(0.02);
    expect(Math.abs(at60.z - at120.z) / Math.abs(at60.z)).toBeLessThan(0.02);
  });

  it("clamps out-of-range inputs", () => {
    const wild = stepVehicle(REST_STATE, { throttle: 50, brake: 0, steer: -9, handbrake: false }, DT);
    const normal = stepVehicle(REST_STATE, { throttle: 1, brake: 0, steer: -1, handbrake: false }, DT);
    expect(wild).toEqual(normal);
  });

  it("rejects a zero or negative time step", () => {
    expect(() => stepVehicle(REST_STATE, NEUTRAL_INPUT, 0)).toThrow(RangeError);
    expect(() => stepVehicle(REST_STATE, NEUTRAL_INPUT, -DT)).toThrow(RangeError);
  });

  it("does not modify the state it was given", () => {
    const before: VehicleState = { ...REST_STATE, speed: 10 };
    const snapshot = { ...before };
    stepVehicle(before, FULL_THROTTLE, DT);
    expect(before).toEqual(snapshot);
  });
});

describe("stepVehicle: handbrake skid (rear wheels locked)", () => {
  const cruising: VehicleState = { ...REST_STATE, speed: 20 };
  /** Angle between where the car points and where it is actually going, in radians. */
  const slipAngle = (s: VehicleState): number => Math.atan2(Math.abs(s.slide ?? 0), Math.abs(s.speed));

  it("keeps the car gripping (no slide) in a normal full-lock turn", () => {
    let s = cruising;
    let worst = 0;
    for (let i = 0; i < 120; i += 1) {
      s = stepVehicle(s, { ...NEUTRAL_INPUT, throttle: 0.5, steer: 1 }, DT);
      worst = Math.max(worst, Math.abs(s.slide ?? 0));
    }
    expect(worst).toBe(0);
  });

  it("swings the tail out: with the handbrake and steering the car slides sideways", () => {
    const s = run(cruising, { ...NEUTRAL_INPUT, steer: 1, handbrake: true }, 0.6);
    expect(Math.abs(s.slide ?? 0)).toBeGreaterThan(3);
    // Turning right, the momentum carries on to the car's left.
    expect(s.slide ?? 0).toBeLessThan(0);
    expect(slipAngle(s)).toBeGreaterThan(15 * (Math.PI / 180));
  });

  it("goes where the momentum carries it, not where the car points", () => {
    const before = cruising;
    const s = stepVehicle(run(before, { ...NEUTRAL_INPUT, steer: 1, handbrake: true }, 0.6), NEUTRAL_INPUT, DT);
    const next = stepVehicle(s, { ...NEUTRAL_INPUT, handbrake: true }, DT);
    const travel = Math.atan2(next.x - s.x, -(next.z - s.z));
    expect(Math.abs(travel - s.heading)).toBeGreaterThan(0.1);
  });

  it("gets grip back after the handbrake is let go", () => {
    const sliding = run(cruising, { ...NEUTRAL_INPUT, steer: 1, handbrake: true }, 0.6);
    const recovered = run(sliding, NEUTRAL_INPUT, 1.5);
    expect(recovered.slide ?? 0).toBe(0);
  });

  it("stops less hard than the foot brake, because only the rear wheels are locked", () => {
    const hand = run(cruising, { ...NEUTRAL_INPUT, handbrake: true }, 1);
    const foot = run(cruising, FULL_BRAKE, 1);
    expect(hand.speed).toBeGreaterThan(foot.speed);
    expect(hand.speed).toBeLessThan(run(cruising, NEUTRAL_INPUT, 1).speed);
  });

  it("never gains energy from sliding", () => {
    let s = cruising;
    const total = (v: VehicleState): number => Math.hypot(v.speed, v.slide ?? 0);
    for (let i = 0; i < 240; i += 1) {
      const next = stepVehicle(s, { ...NEUTRAL_INPUT, steer: i < 60 ? 1 : -1, handbrake: i < 120 }, DT);
      expect(total(next)).toBeLessThanOrEqual(total(s) + 1e-9);
      s = next;
    }
  });
});

describe("stepVehicle: the ground under the tyres", () => {
  const on = (ground: Ground, state: VehicleState, input: VehicleInput, seconds: number): VehicleState => {
    let s = state;
    for (let i = 0; i < Math.round(seconds / DT); i += 1) s = stepVehicle(s, input, DT, ground);
    return s;
  };
  const cruising: VehicleState = { ...REST_STATE, speed: 25 };

  it("drives on asphalt when no ground is given (existing calls unchanged)", () => {
    let a: VehicleState = REST_STATE;
    let b: VehicleState = REST_STATE;
    for (let i = 0; i < 300; i += 1) {
      const input = { ...FULL_THROTTLE, steer: i < 150 ? 0.6 : -1, handbrake: i > 200 && i < 240 };
      a = stepVehicle(a, input, DT);
      b = stepVehicle(b, input, DT, "asphalt");
    }
    expect(b).toEqual(a);
  });

  it("slows the car on grass compared with asphalt, from the same start", () => {
    const road = on("asphalt", cruising, FULL_THROTTLE, 3);
    const grass = on("grass", cruising, FULL_THROTTLE, 3);
    expect(grass.speed).toBeLessThan(road.speed - 5);
    expect(Math.abs(grass.z)).toBeLessThan(Math.abs(road.z));
    // Coasting, grass drags the car down much sooner.
    expect(on("grass", cruising, NEUTRAL_INPUT, 2).speed).toBeLessThan(on("asphalt", cruising, NEUTRAL_INPUT, 2).speed - 3);
  });

  it("gives a clearly lower top speed on grass", () => {
    const road = on("asphalt", REST_STATE, FULL_THROTTLE, 40).speed;
    const grass = on("grass", REST_STATE, FULL_THROTTLE, 40).speed;
    expect(grass).toBeLessThan(road * 0.7);
    expect(grass).toBeGreaterThan(12); // still drivable
    expect(on("sidewalk", REST_STATE, FULL_THROTTLE, 40).speed).toBeGreaterThan(road * 0.9);
  });

  it("pulls away less hard on grass", () => {
    expect(on("grass", REST_STATE, FULL_THROTTLE, 1).speed).toBeLessThan(on("asphalt", REST_STATE, FULL_THROTTLE, 1).speed);
  });

  it("brakes less hard on grass", () => {
    const road = on("asphalt", cruising, FULL_BRAKE, 0.5).speed;
    const grass = on("grass", cruising, FULL_BRAKE, 0.5).speed;
    expect(grass).toBeGreaterThan(road);
  });

  it("grips less on grass: a hard turn turns the car less and makes it slide", () => {
    const turn = { ...NEUTRAL_INPUT, throttle: 0.5, steer: 1 };
    const road = on("asphalt", cruising, turn, 1.5);
    const grass = on("grass", cruising, turn, 1.5);
    expect(Math.abs(road.slide ?? 0)).toBe(0);
    expect(Math.abs(grass.slide ?? 0)).toBeGreaterThan(0.5);
    expect(Math.abs(grass.heading)).toBeLessThan(Math.abs(road.heading));
  });

  it("lets a handbrake slide run on longer on grass", () => {
    const flick = on("asphalt", cruising, { ...NEUTRAL_INPUT, steer: 1, handbrake: true }, 0.5);
    const road = on("asphalt", flick, NEUTRAL_INPUT, 0.5);
    const grass = on("grass", flick, NEUTRAL_INPUT, 0.5);
    expect(Math.abs(grass.slide ?? 0)).toBeGreaterThan(Math.abs(road.slide ?? 0));
  });

  it("has asphalt as the neutral reference in the grip table", () => {
    expect(GROUND_GRIP.asphalt).toEqual({ engine: 1, brake: 1, rolling: 0, cornering: 1, tyreGrip: 1 });
    expect(GROUND_GRIP.grass.tyreGrip).toBeLessThan(GROUND_GRIP.grass.cornering);
  });
});
