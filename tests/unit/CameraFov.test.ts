import { describe, expect, it } from "vitest";
import { horizontalFov, verticalFovFor } from "../../src/core/CameraFov";
import { GameConfig } from "../../src/core/GameConfig";

describe("verticalFovFor", () => {
  it("never shows more than the horizontal limit, even on very wide windows", () => {
    for (const aspect of [16 / 9, 2, 2.16, 21 / 9, 32 / 9]) {
      expect(horizontalFov(verticalFovFor(aspect), aspect)).toBeLessThanOrEqual(GameConfig.maxHorizontalFov + 1e-9);
    }
  });

  it("shrinks the vertical view on a 2.16:1 window instead of stretching to 113 degrees across", () => {
    const aspect = 1917 / 888;
    expect(horizontalFov(GameConfig.cameraFov, aspect)).toBeGreaterThan(110);
    expect(horizontalFov(verticalFovFor(aspect), aspect)).toBeCloseTo(GameConfig.maxHorizontalFov, 6);
    expect(verticalFovFor(aspect)).toBeLessThan(GameConfig.cameraFov);
  });

  it("uses the configured vertical view on narrower windows", () => {
    expect(verticalFovFor(4 / 3)).toBe(GameConfig.cameraFov);
    expect(verticalFovFor(1)).toBe(GameConfig.cameraFov);
  });

  it("falls back to the configured view for a bad aspect ratio", () => {
    expect(verticalFovFor(0)).toBe(GameConfig.cameraFov);
    expect(verticalFovFor(Number.NaN)).toBe(GameConfig.cameraFov);
  });
});
