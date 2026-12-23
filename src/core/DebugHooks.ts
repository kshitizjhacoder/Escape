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
  /** Current look-around angle in radians (positive is right); in the chase view, the orbit angle (C + A/D). */
  readonly lookYaw: number;
  /** Which view is drawn: third person behind the car ("chase", the default) or the cockpit. */
  readonly view: "chase" | "cockpit";
  /** True while the car's exterior model is shown (chase view). */
  readonly carModelVisible: boolean;
  /** How many times the mirror view has been drawn. Grows while the game runs. */
  readonly mirrorFrames: number;
  /** True once the player has started (the linking screen is hidden). */
  readonly started: boolean;
  /** True while recent phone controls are arriving. */
  readonly phoneFresh: boolean;
  /** How the latest phone input arrived (null if none in the last 1.5 s). */
  readonly phoneTransport: "webrtc" | "websocket" | null;
  /** True while the direct WebRTC data channel to the phone is open. */
  readonly phoneDirect: boolean;
  /** Smoothed round-trip delay to the phone in milliseconds, or null. */
  readonly phoneDelayMs: number | null;
  /** Phone link state: "connecting", "waiting", "locked", "connected", "reconnecting" or "unavailable". */
  readonly phoneLink: string;
  /** The steering and throttle the car received last frame (keyboard and phone combined). */
  readonly driveSteer: number;
  readonly driveThrottle: number;
  /** Headlights on, horn sounding, night time. */
  readonly headlights: boolean;
  readonly horn: boolean;
  readonly night: boolean;
  /** What the dashboard display shows: the gear actually in use ("R", "N", "1" to "5"). */
  readonly gear: string;
  /** Gearbox mode: "auto" (default) or "manual" (X / Z, or the phone in tilt mode). */
  readonly gearbox: "auto" | "manual";
  /** Engine rpm as the rev counter shows it. */
  readonly rpm: number;
  /** True for a moment after a manual shift was refused (too fast for that gear). */
  readonly shiftDenied: boolean;
  readonly kmh: number;
  /** Sideways slide speed (m/s), the turn signal, car health and crashes. */
  readonly slide: number;
  readonly indicator: string;
  readonly health: number;
  readonly wrecked: boolean;
  readonly crashes: number;
  /** Trees and posts knocked down in the loaded blocks. */
  readonly fallen: number;
  /** City blocks of buildings currently built around the car. */
  readonly cityBlocks: number;
  /** Physics steps in which the car touched a building, tree or lamp. */
  readonly hits: number;
  /** The police cars chasing the player (empty before the chase starts). */
  readonly police: readonly {
    readonly x: number;
    readonly z: number;
    readonly speed: number;
    readonly role: string;
    readonly mode: string;
    readonly health: number;
  }[];
  /** Times a police car has rammed the player, and sirens sounding now. */
  readonly rams: number;
  readonly sirens: number;
  /** Chase level, phase, cool-down seconds left, cars in this (or the next) chase, and whether they have lost the player. */
  readonly level: number;
  readonly chasePhase: "free" | "chase" | "cooldown" | "escaped" | "busted";
  readonly cooldownLeft: number;
  readonly policeCount: number;
  readonly searching: boolean;
  /** Police markers drawn on the third-person minimap. */
  readonly minimapPolice: number;
  /** Civilian cars around the player, and how often the player has hit one. */
  readonly traffic: readonly {
    readonly x: number;
    readonly z: number;
    readonly speed: number;
    readonly design: number;
    readonly crashed: boolean;
  }[];
  readonly trafficHits: number;
  /** Metres to the city border wall. */
  readonly borderDistance: number;
  /** Engine state ("off", "cranking" or "running") and fuel left (0 to 1). */
  readonly ignition: "off" | "cranking" | "running";
  readonly fuel: number;
  /** What the tyres are on. */
  readonly ground: "asphalt" | "sidewalk" | "grass";
  /** Draw calls and triangles of the last main-view render. */
  readonly drawCalls: number;
  readonly triangles: number;
}

/** Shortcuts for tests: place the car (stopped), set fuel (0 to 1), health (0 to 100) or the level. */
export interface DebugActions {
  placeCar(x: number, z: number, heading?: number): void;
  setFuel(fraction: number): void;
  setHealth(value: number): void;
  setLevel(level: number): void;
}

declare global {
  interface Window {
    __ESCAPE_DEBUG__?: { snapshot: () => DebugSnapshot } & DebugActions;
  }
}

export function exposeDebugSnapshot(read: () => DebugSnapshot, actions: DebugActions): void {
  if (import.meta.env.DEV) {
    window.__ESCAPE_DEBUG__ = { snapshot: read, ...actions };
  }
}
