/**
 * Development-only read access to game state, used by the browser tests.
 * Nothing is exposed in production builds.
 */
export interface DebugSnapshot {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly speed: number;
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
