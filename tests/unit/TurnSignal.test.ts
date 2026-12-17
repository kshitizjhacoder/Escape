import { describe, expect, it } from "vitest";
import { BLINK_PERIOD_MS, TurnSignal } from "../../src/vehicle/TurnSignal";

describe("turn signal", () => {
  it("switches a side on, off again, or over to the other side", () => {
    const s = new TurnSignal();
    expect(s.state).toBe("off");
    s.press("left", 0);
    expect(s.state).toBe("left");
    s.press("left", 100);
    expect(s.state).toBe("off");
    s.press("right", 200);
    s.press("left", 300);
    expect(s.state).toBe("left");
  });

  it("flashes about 85 times a minute, lit the moment it is switched on", () => {
    const s = new TurnSignal();
    s.press("right", 1000);
    expect(s.lampOn(1000)).toBe(true);
    expect(s.lampOn(1000 + BLINK_PERIOD_MS * 0.75)).toBe(false);
    expect(s.lampOn(1000 + BLINK_PERIOD_MS * 1.25)).toBe(true);
    expect(60_000 / BLINK_PERIOD_MS).toBeGreaterThan(60);
    expect(60_000 / BLINK_PERIOD_MS).toBeLessThan(120);
    s.press("right", 5000);
    expect(s.lampOn(5000)).toBe(false);
  });

  it("switches itself off when the wheel comes back after the turn", () => {
    const s = new TurnSignal();
    s.press("left", 0);
    s.update(-0.1, 10); // a small wobble is not a turn
    s.update(0, 20);
    expect(s.state).toBe("left");
    s.update(-0.8, 30); // turning left
    expect(s.state).toBe("left");
    s.update(-0.3, 40); // still coming back
    expect(s.state).toBe("left");
    s.update(0.02, 50); // straight again
    expect(s.state).toBe("off");
  });

  it("does not cancel on steering the other way (a lane change wobble)", () => {
    const s = new TurnSignal();
    s.press("right", 0);
    s.update(-0.9, 10);
    s.update(0, 20);
    expect(s.state).toBe("right");
  });
});
