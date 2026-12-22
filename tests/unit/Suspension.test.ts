import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import { PlayerVehicle, SPAWN_STATE } from "../../src/vehicle/PlayerVehicle";
import { type HeightFn, Suspension, type SuspensionOutput, wheelPositions } from "../../src/vehicle/Suspension";
import type { VehicleState } from "../../src/vehicle/VehiclePhysics";
import { CURB_HEIGHT } from "../../src/world/CityLayout";

const DT = GameConfig.physicsStep;
const FLAT: HeightFn = () => 0;

interface Sample extends SuspensionOutput {
  readonly t: number;
  readonly z: number;
}

/** Drive straight at constant speed along heading 0 (towards −Z) for `seconds`. */
function drive(height: HeightFn, speed: number, seconds: number, start: VehicleState = SPAWN_STATE): Sample[] {
  const s = new Suspension();
  let state = start;
  s.reset(state, height);
  const out: Sample[] = [];
  for (let i = 0; i < Math.round(seconds / DT); i += 1) {
    state = { ...state, x: state.x + Math.sin(state.heading) * speed * DT, z: state.z - Math.cos(state.heading) * speed * DT, speed };
    out.push({ ...s.step(state, DT, height), t: (i + 1) * DT, z: state.z });
  }
  return out;
}

/** A kerb across the road: road for z > −20, sidewalk beyond. */
const kerbAhead: HeightFn = (_x, z) => (z < -20 ? CURB_HEIGHT : 0);
/** The reverse: sidewalk for z > −20, road beyond. */
const kerbDown: HeightFn = (_x, z) => (z < -20 ? 0 : CURB_HEIGHT);

describe("wheelPositions", () => {
  it("puts the axles one wheelbase apart and the wheels inside the body", () => {
    const w = wheelPositions();
    const v = GameConfig.vehicle;
    expect(w).toHaveLength(4);
    expect(w[0]!.forward - w[2]!.forward).toBeCloseTo(v.wheelbase, 9);
    expect(w[0]!.side).toBeLessThan(0);
    expect(w[1]!.side).toBeGreaterThan(0);
    for (const p of w) {
      expect(Math.abs(p.side)).toBeLessThan(v.bodyWidth / 2);
      expect(Math.abs(p.forward)).toBeLessThan(v.bodyLength / 2);
    }
  });
});

describe("Suspension", () => {
  it("stays exactly level on flat road at any speed and heading", () => {
    const s = new Suspension();
    s.reset(SPAWN_STATE, FLAT);
    let state = SPAWN_STATE;
    for (let i = 0; i < 2000; i += 1) {
      const heading = Math.sin(i * 0.01) * 3;
      const speed = 30 * Math.sin(i * 0.003);
      state = { ...state, heading, speed, x: state.x + Math.sin(heading) * speed * DT, z: state.z - Math.cos(heading) * speed * DT };
      const out = s.step(state, DT, FLAT);
      expect(out).toEqual({ height: 0, pitch: 0, roll: 0, jolt: 0, speedLoss: 0 });
    }
  });

  it("lifts the front first, then the rear one wheelbase later, and settles on the kerb", () => {
    const speed = 8;
    const run = drive(kerbAhead, speed, 4);
    const jolts = run.filter((r) => r.jolt > 0);
    // Two thumps: the front axle, then the rear (both wheels of an axle in the same step).
    expect(jolts).toHaveLength(2);
    const gap = jolts[1]!.t - jolts[0]!.t;
    expect(gap).toBeCloseTo(GameConfig.vehicle.wheelbase / speed, 1);

    const beforeRear = run.filter((r) => r.t < jolts[1]!.t);
    const afterRear = run.filter((r) => r.t >= jolts[1]!.t && r.t < jolts[1]!.t + 0.4);
    // Nose up while only the front is on the kerb ...
    expect(Math.max(...beforeRear.map((r) => r.pitch))).toBeGreaterThan(0.03);
    // ... then the rear kicks up and the nose dips: the pitch changes sign.
    expect(Math.min(...afterRear.map((r) => r.pitch))).toBeLessThan(-0.01);
    // A small overshoot, never a wild one.
    expect(Math.max(...run.map((r) => r.height))).toBeLessThan(CURB_HEIGHT + 0.12);
    expect(Math.max(...run.map((r) => Math.abs(r.pitch)))).toBeLessThan(0.15);

    const last = run[run.length - 1]!;
    expect(last.height).toBeCloseTo(CURB_HEIGHT, 2);
    expect(Math.abs(last.pitch)).toBeLessThan(0.003);
    expect(Math.abs(last.roll)).toBeLessThan(1e-9);
  });

  it("lifts the front first whichever way the car faces", () => {
    // Facing +X (heading π/2), with a kerb at x > 20.
    const height: HeightFn = (x) => (x > 20 ? CURB_HEIGHT : 0);
    const run = drive(height, 10, 3, { ...SPAWN_STATE, x: 0, z: 0, heading: Math.PI / 2 });
    const first = run.find((r) => Math.abs(r.pitch) > 0.01)!;
    expect(first.pitch).toBeGreaterThan(0);
    expect(run[run.length - 1]!.height).toBeCloseTo(CURB_HEIGHT, 2);
  });

  it("rolls the car with its left wheels up on a kerb", () => {
    // A kerb to the left of the car's centre line, driving along it (heading 0).
    const height: HeightFn = (x) => (x < -0.4 ? CURB_HEIGHT : 0);
    const run = drive(height, 6, 4, { ...SPAWN_STATE, x: 0, z: 0 });
    const last = run[run.length - 1]!;
    const track = wheelPositions()[1]!.side * 2;
    expect(last.roll).toBeLessThan(0);
    expect(last.roll).toBeCloseTo(-CURB_HEIGHT / track, 2);
    expect(last.height).toBeCloseTo(CURB_HEIGHT / 2, 2);
    expect(Math.abs(last.pitch)).toBeLessThan(0.003);
  });

  it("drops off a kerb with a softer thud and settles on the road", () => {
    const down = drive(kerbDown, 8, 4);
    const up = drive(kerbAhead, 8, 4);
    const thud = Math.max(...down.map((r) => r.jolt));
    const kick = Math.max(...up.map((r) => r.jolt));
    expect(thud).toBeGreaterThan(0);
    expect(thud).toBeLessThan(kick);
    // Going down costs no speed.
    expect(down.reduce((a, r) => a + r.speedLoss, 0)).toBe(0);
    const first = down.find((r) => Math.abs(r.pitch) > 0.01)!;
    expect(first.pitch).toBeLessThan(0); // nose drops first
    const last = down[down.length - 1]!;
    expect(Math.abs(last.height)).toBeLessThan(0.005);
    expect(Math.abs(last.pitch)).toBeLessThan(0.003);
  });

  it("hits harder and scrubs more speed the faster the car climbs a kerb", () => {
    const climb = (speed: number): { loss: number; jolt: number } => {
      const run = drive(kerbAhead, speed, 30 / speed + 1);
      return { loss: run.reduce((a, r) => a + r.speedLoss, 0), jolt: Math.max(...run.map((r) => r.jolt)) };
    };
    const slow = climb(3);
    const mid = climb(10);
    const fast = climb(25);
    expect(slow.loss).toBeGreaterThan(0);
    expect(mid.loss).toBeGreaterThan(slow.loss);
    expect(fast.loss).toBeGreaterThan(mid.loss);
    // Small: a few percent of the speed.
    expect(fast.loss).toBeLessThan(0.1 * 25);
    expect(mid.jolt).toBeGreaterThan(slow.jolt);
    expect(fast.jolt).toBeGreaterThanOrEqual(mid.jolt);
    expect(fast.jolt).toBeLessThanOrEqual(1);
  });

  it("stays finite and bounded over thousands of steps on rough ground, at any speed and step size", () => {
    // A patchwork of road, kerbs and verges.
    const rough: HeightFn = (x, z) => {
      const cell = Math.floor(x / 3) * 7 + Math.floor(z / 2) * 13;
      return [0, CURB_HEIGHT, 0.22, 0.12, 0][((cell % 5) + 5) % 5]!;
    };
    const s = new Suspension();
    let state: VehicleState = { x: 0, z: 0, heading: 0, speed: 0 };
    s.reset(state, rough);
    const steps = [DT, DT, DT, 0.1, 0.25, 1, 5, 0, -1, 1e-6];
    for (let i = 0; i < 6000; i += 1) {
      const dt = steps[i % steps.length]!;
      const speed = 60 * Math.sin(i * 0.013);
      const heading = state.heading + 0.05 * Math.sin(i * 0.07);
      const move = Math.max(0, dt);
      state = { heading, speed, x: state.x + Math.sin(heading) * speed * move, z: state.z - Math.cos(heading) * speed * move };
      const out = s.step(state, dt, rough);
      for (const v of [out.height, out.pitch, out.roll, out.jolt, out.speedLoss]) expect(Number.isFinite(v)).toBe(true);
      expect(Math.abs(out.pitch)).toBeLessThanOrEqual(0.35);
      expect(Math.abs(out.roll)).toBeLessThanOrEqual(0.35);
      expect(out.height).toBeGreaterThan(-0.5);
      expect(out.height).toBeLessThan(1.3);
      expect(out.jolt).toBeGreaterThanOrEqual(0);
      expect(out.jolt).toBeLessThanOrEqual(1);
      expect(out.speedLoss).toBeGreaterThanOrEqual(0);
      expect(out.speedLoss).toBeLessThanOrEqual(Math.abs(speed) + 1e-9);
    }
  });

  it("ignores bad heights and puts the body straight onto ground after a teleport", () => {
    const s = new Suspension();
    s.reset(SPAWN_STATE, FLAT);
    const nan = s.step({ ...SPAWN_STATE, speed: 5 }, DT, () => Number.NaN);
    expect(nan.height).toBe(0);
    const high: HeightFn = () => 5;
    const out = s.step({ ...SPAWN_STATE, speed: 5 }, DT, high);
    expect(out.height).toBeCloseTo(5, 9);
    expect(out.pitch).toBeCloseTo(0, 9);
  });

  it("resets onto the kerb at rest", () => {
    const s = new Suspension();
    const out = s.reset({ ...SPAWN_STATE, z: -30 }, kerbAhead);
    expect(out.height).toBeCloseTo(CURB_HEIGHT, 9);
    expect(out.pitch).toBe(0);
    expect(s.step({ ...SPAWN_STATE, z: -30 }, DT, kerbAhead).height).toBeCloseTo(CURB_HEIGHT, 9);
  });
});

describe("PlayerVehicle pose", () => {
  const worldPoint = (v: PlayerVehicle, local: THREE.Vector3): THREE.Vector3 => {
    v.object.updateMatrixWorld(true);
    return local.clone().applyMatrix4(v.object.matrixWorld);
  };

  it("is level at the spawn on flat road", () => {
    const v = new PlayerVehicle(new THREE.Scene());
    expect(v.object.position.y).toBe(0);
    expect(v.object.rotation.x).toBe(0);
    expect(v.object.rotation.z).toBe(0);
    expect(v.object.rotation.y).toBe(-SPAWN_STATE.heading);
  });

  it("raises the nose for positive pitch and the right side for positive roll, whatever the heading", () => {
    const v = new PlayerVehicle(new THREE.Scene());
    v.setState({ ...SPAWN_STATE, heading: 1.1 });
    v.setPose({ height: 0.1, pitch: 0.05, roll: 0 });
    const nose = worldPoint(v, new THREE.Vector3(0, 0, -2));
    const tail = worldPoint(v, new THREE.Vector3(0, 0, 2));
    expect(nose.y).toBeGreaterThan(tail.y);
    expect((nose.y + tail.y) / 2).toBeCloseTo(0.1, 9);
    // The nose still points along the heading: forward (sin h, −cos h).
    expect(Math.atan2(nose.x - tail.x, -(nose.z - tail.z))).toBeCloseTo(1.1, 9);

    v.setPose({ height: 0, pitch: 0, roll: 0.05 });
    const right = worldPoint(v, new THREE.Vector3(1, 0, 0));
    const left = worldPoint(v, new THREE.Vector3(-1, 0, 0));
    expect(right.y).toBeGreaterThan(left.y);

    v.reset();
    expect(v.object.position.y).toBe(0);
    expect(v.object.rotation.x).toBe(0);
  });
});
