import { describe, expect, it } from "vitest";
import { IGNITION, Ignition } from "../../src/vehicle/Ignition";

describe("Ignition", () => {
  it("starts off by default, or running when asked", () => {
    expect(new Ignition().state).toBe("off");
    expect(new Ignition().running).toBe(false);
    expect(new Ignition("running").running).toBe(true);
  });

  it("cranks for about 0.9 s before running", () => {
    const ignition = new Ignition();
    ignition.toggle(1000);
    expect(ignition.state).toBe("cranking");
    ignition.update(1000 + IGNITION.crankMs - 1, false);
    expect(ignition.state).toBe("cranking");
    expect(ignition.running).toBe(false);
    ignition.update(1000 + IGNITION.crankMs, false);
    expect(ignition.state).toBe("running");
    expect(ignition.running).toBe(true);
    expect(IGNITION.crankMs).toBeGreaterThanOrEqual(700);
    expect(IGNITION.crankMs).toBeLessThanOrEqual(1200);
  });

  it("toggle switches a running or cranking engine off", () => {
    const ignition = new Ignition("running");
    ignition.toggle(0);
    expect(ignition.state).toBe("off");
    ignition.toggle(100);
    expect(ignition.state).toBe("cranking");
    ignition.toggle(200);
    expect(ignition.state).toBe("off");
    // Cranking was cancelled, so time passing does not start it.
    ignition.update(5000, false);
    expect(ignition.state).toBe("off");
  });

  it("stalls a running engine when the tank runs dry", () => {
    const ignition = new Ignition("running");
    ignition.update(0, false);
    expect(ignition.running).toBe(true);
    ignition.update(16, true);
    expect(ignition.state).toBe("off");
  });

  it("fails to start on an empty tank: cranks, then falls back to off", () => {
    const ignition = new Ignition();
    ignition.toggle(0);
    ignition.update(100, true);
    expect(ignition.state).toBe("cranking");
    ignition.update(IGNITION.crankMs, true);
    expect(ignition.state).toBe("off");
  });

  it("auto-starts on the first throttle press while off, only once", () => {
    const ignition = new Ignition();
    expect(ignition.throttlePressed(0)).toBe(true);
    expect(ignition.state).toBe("cranking");
    ignition.update(IGNITION.crankMs, false);
    expect(ignition.running).toBe(true);
    // Switched off by the key: the throttle no longer starts it.
    ignition.toggle(2000);
    expect(ignition.throttlePressed(2100)).toBe(false);
    expect(ignition.state).toBe("off");
  });

  it("does not auto-start after the player has used the key", () => {
    const ignition = new Ignition();
    ignition.toggle(0);
    ignition.toggle(10);
    expect(ignition.throttlePressed(20)).toBe(false);
    expect(ignition.state).toBe("off");
  });

  it("does not auto-start after a stall, and throttle on a running engine changes nothing", () => {
    const ignition = new Ignition("running");
    expect(ignition.throttlePressed(0)).toBe(false);
    expect(ignition.running).toBe(true);
    ignition.stall();
    expect(ignition.state).toBe("off");
    expect(ignition.throttlePressed(10)).toBe(false);
  });

  it("reset puts the engine back to running and re-arms auto-start", () => {
    const ignition = new Ignition();
    ignition.toggle(0);
    ignition.toggle(1);
    ignition.reset(5);
    expect(ignition.state).toBe("running");
    ignition.toggle(10);
    expect(ignition.state).toBe("off");
    // The key was used after the reset, so no auto-start.
    expect(ignition.throttlePressed(20)).toBe(false);
    ignition.reset(30);
    ignition.stall();
    ignition.reset(40);
    expect(ignition.running).toBe(true);
  });
});
