import { GameConfig } from "./GameConfig";

const DEG = Math.PI / 180;

/**
 * Vertical field of view (degrees) for a window of the given aspect ratio (width / height).
 * Uses `GameConfig.cameraFov`, unless that would make the horizontal view wider than
 * `GameConfig.maxHorizontalFov`; then the vertical view shrinks so the horizontal view is
 * exactly that limit. This stops very wide windows from stretching the cockpit.
 */
export function verticalFovFor(aspect: number): number {
  if (!(aspect > 0) || !Number.isFinite(aspect)) {
    return GameConfig.cameraFov;
  }
  const halfHorizontal = (GameConfig.maxHorizontalFov * DEG) / 2;
  const limitedVertical = (2 * Math.atan(Math.tan(halfHorizontal) / aspect)) / DEG;
  return Math.min(GameConfig.cameraFov, limitedVertical);
}

/** Horizontal field of view (degrees) for a vertical field of view and aspect ratio. */
export function horizontalFov(verticalFovDeg: number, aspect: number): number {
  return (2 * Math.atan(Math.tan((verticalFovDeg * DEG) / 2) * aspect)) / DEG;
}
