import { describe, expect, it } from "vitest";
import {
  CRANK_SECONDS,
  IDLE_RPM,
  REDLINE_RPM,
  SHUTDOWN_SECONDS,
  crankEnvelope,
  firingHz,
  growlFor,
  ignitionFrame,
  intakeFor,
  jitterFor,
  misfireChance,
  overrunPopChance,
  pulseShape,
  revFraction,
  shutdownEnvelope,
  whineFor,
} from "../../src/audio/EngineModel";

describe("firing rate of a twin-rotor rotary", () => {
  it("gives two exhaust events per eccentric-shaft turn", () => {
    expect(firingHz(IDLE_RPM)).toBeCloseTo((850 / 60) * 2);
    expect(firingHz(REDLINE_RPM)).toBeCloseTo((8000 / 60) * 2);
    expect(firingHz(0)).toBe(0);
    expect(firingHz(-100)).toBe(0);
  });

  it("maps idle to 0 and the redline to 1", () => {
    expect(revFraction(IDLE_RPM)).toBe(0);
    expect(revFraction(300)).toBe(0);
    expect(revFraction(REDLINE_RPM)).toBe(1);
    expect(revFraction(4425)).toBeCloseTo(0.5);
  });
});

describe("growl and whine by gear (the earlier request still holds)", () => {
  it("growls strongest in first and second, calmer from third", () => {
    for (const low of ["1", "2"]) {
      for (const high of ["3", "4", "5"]) expect(growlFor(low, 1)).toBeGreaterThan(growlFor(high, 1));
    }
    expect(growlFor("4", 1)).toBeLessThanOrEqual(growlFor("3", 1));
    expect(growlFor("1", 1)).toBeGreaterThan(growlFor("1", 0));
  });

  it("whines a little in reverse and first only (and a trace in second)", () => {
    expect(whineFor("1", 1, 4000)).toBeGreaterThan(0.3);
    expect(whineFor("R", 1, 4000)).toBeGreaterThan(0.3);
    expect(whineFor("2", 1, 4000)).toBeLessThan(whineFor("1", 1, 4000) * 0.3);
    for (const gear of ["3", "4", "5", "N"]) expect(whineFor(gear, 1, 4000)).toBe(0);
    expect(whineFor("1", 1, IDLE_RPM)).toBe(0);
  });
});

describe("jitterFor", () => {
  it("is lumpy at idle and smooth at high revs", () => {
    const idle = jitterFor(IDLE_RPM);
    const high = jitterFor(7000);
    expect(idle.amp).toBeGreaterThan(high.amp * 2.5);
    expect(idle.time).toBeGreaterThan(high.time * 2.5);
    expect(idle.lope).toBeGreaterThan(high.lope * 2.5);
    expect(idle.wander).toBeGreaterThan(high.wander * 2.5);
    expect(jitterFor(3000).amp).toBeLessThan(idle.amp);
    expect(jitterFor(3000).amp).toBeGreaterThan(high.amp);
  });

  it("gets rougher with damage", () => {
    const fine = jitterFor(3000, 0);
    const hurt = jitterFor(3000, 1);
    expect(hurt.amp).toBeGreaterThan(fine.amp);
    expect(hurt.time).toBeGreaterThan(fine.time);
    expect(jitterFor(3000)).toEqual(fine);
  });

  it("keeps timing spread small enough that events stay in order", () => {
    expect(jitterFor(0, 1).time).toBeLessThan(0.45);
  });
});

describe("pulseShape", () => {
  it("is sharper, harder and raspier under load", () => {
    const light = pulseShape(0, 3000);
    const full = pulseShape(1, 3000);
    expect(full.width).toBeLessThan(light.width);
    expect(full.strength).toBeGreaterThan(light.strength);
    expect(full.rasp).toBeGreaterThan(light.rasp);
    expect(pulseShape(5, 3000)).toEqual(full);
  });
});

describe("intakeFor", () => {
  it("rises with throttle and revs", () => {
    expect(intakeFor(1, 4000)).toBeGreaterThan(intakeFor(0.2, 4000));
    expect(intakeFor(1, 7000)).toBeGreaterThan(intakeFor(1, 2000));
    expect(intakeFor(1, REDLINE_RPM)).toBeLessThanOrEqual(1);
  });
});

describe("overrunPopChance", () => {
  it("only pops with the throttle lifted at high revs, and subtly", () => {
    expect(overrunPopChance(6000, 0.8, 0)).toBe(0);
    expect(overrunPopChance(2000, 0, 0)).toBe(0);
    const pop = overrunPopChance(6500, 0, 0.1);
    expect(pop).toBeGreaterThan(0);
    // Subtle: a few pops a second at most (chance per exhaust event).
    expect(pop * firingHz(6500)).toBeLessThan(12);
    expect(overrunPopChance(REDLINE_RPM, 0, 0)).toBeLessThan(0.05);
  });

  it("fades out after the lift", () => {
    expect(overrunPopChance(6000, 0, 3)).toBeLessThan(overrunPopChance(6000, 0, 0.2) * 0.3);
  });
});

describe("misfireChance", () => {
  it("turns misfires per second into a chance per event", () => {
    expect(misfireChance(0, 3000)).toBe(0);
    expect(misfireChance(3, 3000)).toBeCloseTo(3 / firingHz(3000));
    expect(misfireChance(1000, 300)).toBe(1);
    expect(misfireChance(3, 0)).toBe(0);
  });
});

describe("crankEnvelope", () => {
  it("whirrs the starter, then catches unevenly, then runs", () => {
    const early = crankEnvelope(0.2);
    expect(early.starter).toBeCloseTo(1);
    expect(early.fire).toBe(0);
    expect(early.rpm).toBeLessThan(400);
    const catching = crankEnvelope(0.55);
    expect(catching.fire).toBeGreaterThan(0.1);
    expect(catching.fire).toBeLessThan(0.9);
    const running = crankEnvelope(CRANK_SECONDS + 0.1);
    expect(running.fire).toBeCloseTo(1);
    expect(running.starter).toBe(0);
    expect(running.rpm).toBeGreaterThan(IDLE_RPM);
    expect(running.level).toBeCloseTo(1);
  });

  it("changes smoothly, with no jumps", () => {
    let prev = crankEnvelope(0);
    for (let t = 0.01; t <= 1.5; t += 0.01) {
      const now = crankEnvelope(t);
      expect(Math.abs(now.rpm - prev.rpm)).toBeLessThan(40);
      expect(Math.abs(now.starter - prev.starter)).toBeLessThan(0.25);
      expect(Math.abs(now.level - prev.level)).toBeLessThan(0.1);
      prev = now;
    }
  });
});

describe("shutdownEnvelope", () => {
  it("cuts the fuel and lets the revs die away over 0.6 s", () => {
    const start = shutdownEnvelope(0, 3000);
    expect(start.rpm).toBe(3000);
    expect(start.level).toBe(1);
    expect(start.fire).toBe(0);
    const mid = shutdownEnvelope(0.3, 3000);
    expect(mid.rpm).toBeGreaterThan(0);
    expect(mid.rpm).toBeLessThan(3000);
    expect(mid.level).toBeGreaterThan(0);
    expect(mid.level).toBeLessThan(1);
    const end = shutdownEnvelope(SHUTDOWN_SECONDS, 3000);
    expect(end.rpm).toBe(0);
    expect(end.level).toBe(0);
  });

  it("falls steadily", () => {
    let prev = shutdownEnvelope(0, 5000);
    for (let t = 0.02; t <= 0.7; t += 0.02) {
      const now = shutdownEnvelope(t, 5000);
      expect(now.rpm).toBeLessThanOrEqual(prev.rpm);
      expect(now.level).toBeLessThanOrEqual(prev.level);
      prev = now;
    }
  });

  it("is silent if the engine was never running", () => {
    expect(shutdownEnvelope(0, 0).level).toBe(0);
    expect(shutdownEnvelope(0, Number.NaN).level).toBe(0);
  });
});

describe("ignitionFrame", () => {
  it("passes the engine's own revs through while running", () => {
    expect(ignitionFrame("running", 5, 4200, 0)).toEqual({ rpm: 4200, fire: 1, starter: 0, level: 1 });
  });

  it("uses the crank and shutdown envelopes", () => {
    expect(ignitionFrame("cranking", 0.3, 4200, 0)).toEqual(crankEnvelope(0.3));
    expect(ignitionFrame("off", 0.3, 4200, 2500)).toEqual(shutdownEnvelope(0.3, 2500));
  });
});
