/**
 * Tunable values for Project ESCAPE.
 * Values come from the design doc (Section 2.7) and are added here
 * only when a system uses them. Nothing else should hard-code these numbers.
 */
export const GameConfig = {
  /** Physics and simulation step in seconds (fixed timestep, 60 Hz). */
  physicsStep: 1 / 60,

  /** Largest real frame time the loop will simulate, to avoid a spiral of catch-up steps. */
  maxFrameTime: 0.25,

  /** Camera field of view in degrees. */
  cameraFov: 70,

  /** Near and far clipping distances in metres. */
  cameraNear: 0.1,
  cameraFar: 2000,

  /** Maximum device pixel ratio, to keep the integrated GPU within budget. */
  maxPixelRatio: 1.5,
} as const;
