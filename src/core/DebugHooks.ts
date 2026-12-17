/**
 * Development-only read access to game state, used by the browser tests.
 * Nothing is exposed in production builds.
 */
export interface DebugSnapshot {
  /** Car position and motion. */
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly speed: number;
  /** Cockpit camera position in world space. */
  readonly cameraX: number;
  readonly cameraY: number;
  readonly cameraZ: number;
  /** Current look-around angle in radians (positive is right). */
  readonly lookYaw: number;
  /** How many times the mirror view has been drawn. Grows while the game runs. */
  readonly mirrorFrames: number;
}

declare global {
  interface Window {
    __ESCAPE_DEBUG__?: { snapshot: () => DebugSnapshot };
  }
}

export function exposeDebugSnapshot(read: () => DebugSnapshot): void {
  if (import.meta.env.DEV) {
    window.__ESCAPE_DEBUG__ = { snapshot: read };
  }
}
