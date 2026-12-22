import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import { impactResponse, IMPACT_RULES } from "../../src/physics/AccidentImpact";
import { type Collider, resolveCollisions } from "../../src/physics/Collision";
import {
  frontAxleOffset,
  NEUTRAL_INPUT,
  rearAxleOffset,
  REST_STATE,
  stepVehicle,
  type VehicleInput,
  type VehicleState,
} from "../../src/vehicle/VehiclePhysics";

const DT = GameConfig.physicsStep;
const c = GameConfig.vehicle;

/** A point of the body, `along` metres forward of the centre and `across` metres to the right. */
function bodyPoint(s: VehicleState, along: number, across: number): { x: number; z: number } {
  const fx = Math.sin(s.heading);
  const fz = -Math.cos(s.heading);
  return { x: s.x + fx * along + Math.cos(s.heading) * across, z: s.z + fz * along + Math.sin(s.heading) * across };
}

/** Sideways speed (to the car's right, m/s) of a body point over one step from s with input. */
function pointSideways(s: VehicleState, input: VehicleInput, along: number, across = 0): number {
  const next = stepVehicle(s, input, DT);
  const a = bodyPoint(s, along, across);
  const b = bodyPoint(next, along, across);
  const h = (s.heading + next.heading) / 2;
  return ((b.x - a.x) * Math.cos(h) + (b.z - a.z) * Math.sin(h)) / DT;
}

function run(s: VehicleState, input: VehicleInput, steps: number): VehicleState {
  let out = s;
  for (let i = 0; i < steps; i += 1) out = stepVehicle(out, input, DT);
  return out;
}

describe("a 4 m car turning about its rear axle", () => {
  it("has a 2.5 m wheelbase with sensible overhangs (0.85 m front, 0.65 m rear)", () => {
    expect(c.bodyLength).toBe(4);
    expect(c.wheelbase).toBeCloseTo(2.5, 9);
    expect(rearAxleOffset()).toBeCloseTo(-1.35, 9);
    expect(frontAxleOffset()).toBeCloseTo(1.15, 9);
    expect(c.bodyLength / 2 - frontAxleOffset()).toBeCloseTo(0.85, 9);
  });

  it("drives straight exactly as before: the centre moves along the heading", () => {
    let s: VehicleState = { ...REST_STATE, x: 3, heading: 0.7 };
    for (let i = 0; i < 300; i += 1) s = stepVehicle(s, { ...NEUTRAL_INPUT, throttle: 1 }, DT);
    expect(s.heading).toBe(0.7);
    // Still on the line through (3, 0) along (sin 0.7, -cos 0.7).
    const cross = (s.x - 3) * -Math.cos(0.7) - s.z * Math.sin(0.7);
    expect(Math.abs(cross)).toBeLessThan(1e-9);
  });

  it("in a gripping turn the rear axle does not slide, the front sweeps wide and the rear overhang swings out a little", () => {
    const s: VehicleState = { ...REST_STATE, speed: 4 };
    const turnRight = { ...NEUTRAL_INPUT, steer: 1, throttle: 0.2 };
    const warm = run(s, turnRight, 30);
    expect(warm.slide ?? 0).toBe(0);
    expect(warm.yawRate ?? 0).toBeGreaterThan(0.3);
    // Rear axle: no sideways motion. Front bumper: into the turn (right). Rear bumper: out (left).
    // (Not exactly 0: the step moves along the chord, and this measures against the mid heading.)
    expect(Math.abs(pointSideways(warm, turnRight, rearAxleOffset()))).toBeLessThan(0.05);
    expect(pointSideways(warm, turnRight, c.bodyLength / 2)).toBeGreaterThan(1);
    const rearSwing = pointSideways(warm, turnRight, -c.bodyLength / 2);
    expect(rearSwing).toBeLessThan(-0.1);
    expect(rearSwing).toBeGreaterThan(-0.6);
  });

  it("swings the tail right out in a handbrake skid, turning about the front instead", () => {
    const s: VehicleState = { ...REST_STATE, speed: 15 };
    const grip = { ...NEUTRAL_INPUT, steer: 1 };
    const skid = { ...grip, handbrake: true };
    const gripping = run(s, grip, 30);
    const skidding = run(s, skid, 30);
    expect(skidding.pivot).toBeCloseTo(frontAxleOffset(), 9);
    expect(gripping.pivot).toBeCloseTo(rearAxleOffset(), 9);
    const tailGrip = pointSideways(gripping, grip, -c.bodyLength / 2);
    const tailSkid = pointSideways(skidding, skid, -c.bodyLength / 2);
    // Both swing out to the left in a right turn; the skid several times faster.
    expect(tailSkid).toBeLessThan(-4);
    expect(tailSkid).toBeLessThan(tailGrip * 3);
    // The pivot moves smoothly, not in one jump.
    const first = stepVehicle(s, skid, DT);
    expect(Math.abs((first.pivot ?? 0) - rearAxleOffset())).toBeLessThan(0.2);
  });

  it("does not jump when the handbrake is pulled mid-turn", () => {
    const s = run({ ...REST_STATE, speed: 12 }, { ...NEUTRAL_INPUT, steer: 1 }, 30);
    const a = stepVehicle(s, { ...NEUTRAL_INPUT, steer: 1 }, DT);
    const b = stepVehicle(s, { ...NEUTRAL_INPUT, steer: 1, handbrake: true }, DT);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(0.05);
  });

  it("lets a knock's spin die away", () => {
    const knocked: VehicleState = { ...REST_STATE, speed: 5, spin: 1 };
    const after = run(knocked, NEUTRAL_INPUT, 120);
    expect(after.heading).toBeGreaterThan(0.2);
    expect(Math.abs(after.spin ?? 0)).toBeLessThan(0.01);
  });
});

describe("the rear and the corners hit things", () => {
  /** Throttle that about holds 3 m/s against rolling resistance, so the turning circle stays put. */
  const SLOW_TURN = { ...NEUTRAL_INPUT, steer: 1, throttle: 0.055 };
  /** Radius of the rear axle's circle at full lock and 3 m/s. */
  const axleRadius = c.wheelbase / Math.tan(c.maxSteerAngle / (1 + 3 * c.steerSpeedFalloff));

  it("in a sharp slow turn, the rear corner swings out into a post the side was clear of", () => {
    const { bodyWidth } = c;
    // A thin post 1.5 cm off the car's left side, level with the rear axle. At full lock the
    // tail swings about 3 cm wider than the side, so it clips the post as the car pulls past.
    const post: Collider = { kind: "circle", x: -(bodyWidth / 2 + 0.015 + 0.1), z: -rearAxleOffset(), r: 0.1, what: "pole" };
    expect(resolveCollisions(REST_STATE, [post]).hit).toBe(false);
    let s: VehicleState = { ...REST_STATE, speed: 3 };
    let first: ReturnType<typeof resolveCollisions> | null = null;
    for (let i = 0; i < 120 && !first; i += 1) {
      const r = resolveCollisions(stepVehicle(s, SLOW_TURN, DT), [post]);
      if (r.hit) first = r;
      s = r.state;
    }
    expect(first).not.toBeNull();
    expect(first?.part).toBe("rear");
    // Only a nudge: the car keeps going and its turn is checked.
    expect(first?.state.speed ?? 0).toBeGreaterThan(2);
    expect(first?.damage).toBe(0);
  });

  it("in a tight turn round a corner, the side cuts inside the front's path and hits a post the front cleared", () => {
    // Heading 0, rear axle at (0, +1.35); turning right, the circles are centred at (R, 1.35).
    const R = axleRadius;
    const centre = { x: R, z: -rearAxleOffset() };
    const frontCornerRadius = Math.hypot(R - c.bodyWidth / 2, c.wheelbase + (c.bodyLength / 2 - frontAxleOffset()));
    const insideRadius = R - c.bodyWidth / 2;
    // A post on a circle half-way between the inside of the rear axle and the front-right
    // corner, 60° round the turn ahead of the car: the front corner passes 40 cm outside it.
    const rho = (insideRadius + frontCornerRadius) / 2;
    const angle = Math.PI / 3;
    const post: Collider = { kind: "circle", x: centre.x - rho * Math.cos(angle), z: centre.z - rho * Math.sin(angle), r: 0.1, what: "pole" };
    expect(frontCornerRadius - rho).toBeGreaterThan(0.4);
    let s: VehicleState = { ...REST_STATE, speed: 3 };
    let first: ReturnType<typeof resolveCollisions> | null = null;
    for (let i = 0; i < 300 && !first; i += 1) {
      const r = resolveCollisions(stepVehicle(s, SLOW_TURN, DT), [post]);
      if (r.hit) first = r;
      s = r.state;
    }
    // The rear wheels track inside the front: the right side (behind the front zone) hits it.
    expect(first?.part).toBe("right");
  });

  it("knocks the tail back in a handbrake skid next to a wall, without stopping the car dead", () => {
    // A long wall 30 cm off the car's left side.
    const wall: Collider = { kind: "box", minX: -6, maxX: -(c.bodyWidth / 2 + 0.3), minZ: -200, maxZ: 50 };
    let s: VehicleState = { ...REST_STATE, speed: 12 };
    let first: ReturnType<typeof resolveCollisions> | null = null;
    let yawBefore = 0;
    for (let i = 0; i < 120 && !first; i += 1) {
      const moved = stepVehicle(s, { ...NEUTRAL_INPUT, steer: 1, handbrake: true }, DT);
      const r = resolveCollisions(moved, [wall]);
      if (r.hit) {
        first = r;
        yawBefore = moved.yawRate ?? 0;
      }
      s = r.state;
    }
    expect(first?.part).toBe("rear");
    expect(first?.what).toBe("building");
    expect(first?.state.speed ?? 0).toBeGreaterThan(5);
    expect(first?.state.yawRate ?? 0).toBeLessThan(yawBefore);
    expect(first?.damage ?? 0).toBeGreaterThan(0);
  });
});

describe("corner hits in the crash rules", () => {
  // Heading 0: forward -Z, right +X. The rear-left corner is at (-0.95, +2) from the centre.
  const rearLeft = { x: -c.bodyWidth / 2, z: c.bodyLength / 2 };
  const pushRight = { nx: 1, nz: 0 } as const;

  it("checks the swing of a rear corner and nudges the car, instead of stopping it", () => {
    const turning: VehicleState = { ...REST_STATE, speed: 3, yawRate: 0.5, pivot: rearAxleOffset() };
    const r = impactResponse(turning, pushRight.nx, pushRight.nz, "building", true, rearLeft);
    expect(r.stopped).toBe(false);
    // The corner swings out at turn rate × its distance behind the rear axle (the overhang).
    expect(r.impact).toBeCloseTo(0.5 * c.rearOverhang, 6);
    expect(r.state.speed).toBeGreaterThan(2.5);
    expect(r.state.yawRate ?? 0).toBeLessThan(0.5);
    // After the knock the corner no longer moves into the wall.
    const omega = r.state.yawRate ?? 0;
    const centreSlide = (r.state.slide ?? 0) - omega * (r.state.pivot ?? 0);
    // Corner velocity along +X = centre slide (right is +X) - turn rate × its +Z offset.
    expect(-(centreSlide - omega * rearLeft.z)).toBeLessThanOrEqual(1e-9);
  });

  it("scales damage with the corner's speed into the obstacle, not only the car's forward speed", () => {
    const skid = (yawRate: number): VehicleState => ({ ...REST_STATE, speed: 5, yawRate, pivot: frontAxleOffset() });
    const slow = impactResponse(skid(1), pushRight.nx, pushRight.nz, "building", true, rearLeft);
    const fast = impactResponse(skid(2), pushRight.nx, pushRight.nz, "building", true, rearLeft);
    const lever = c.bodyLength / 2 + frontAxleOffset();
    expect(slow.impact).toBeCloseTo(1 * lever, 6);
    expect(fast.impact).toBeCloseTo(2 * lever, 6);
    expect(slow.damage).toBeGreaterThan(0);
    expect(fast.damage).toBeGreaterThan(slow.damage * 2);
    expect(slow.stopped || fast.stopped).toBe(false);
    // Same forward speed with no turn: the rear does not touch at all.
    expect(impactResponse(skid(0), pushRight.nx, pushRight.nz, "building", true, rearLeft).impact).toBe(0);
  });

  it("still stops dead on a head-on hit, even while turning", () => {
    const s: VehicleState = { ...REST_STATE, speed: 15, yawRate: 0.3, pivot: rearAxleOffset() };
    const r = impactResponse(s, 0, 1, "building", true, { x: 0, z: -c.bodyLength / 2 });
    expect(r.stopped).toBe(true);
    expect(r.state.speed).toBe(0);
    expect(r.state.yawRate).toBe(0);
    expect(r.damage).toBeGreaterThan(30);
  });

  it("knocks down a post the tail swings into hard enough", () => {
    const s: VehicleState = { ...REST_STATE, speed: 5, yawRate: 2, pivot: frontAxleOffset() };
    const r = impactResponse(s, pushRight.nx, pushRight.nz, "pole", true, rearLeft);
    expect(r.impact).toBeGreaterThan(IMPACT_RULES.pole.breaksAt);
    expect(r.breaks).toBe(true);
  });

  it("does no new damage while the corner stays against the obstacle", () => {
    const s: VehicleState = { ...REST_STATE, speed: 5, yawRate: 2, pivot: frontAxleOffset() };
    expect(impactResponse(s, pushRight.nx, pushRight.nz, "building", false, rearLeft).damage).toBe(0);
  });
});
