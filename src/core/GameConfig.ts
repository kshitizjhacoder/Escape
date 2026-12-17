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

  /** Arcade vehicle handling (starting values, tune during playtesting). */
  vehicle: {
    /** Forward top speed in metres per second (about 126 km/h). */
    maxForwardSpeed: 35,
    /** Reverse top speed in metres per second. */
    maxReverseSpeed: 8,
    /** Acceleration at zero speed in m/s². Falls off linearly to zero at top speed. */
    engineAccel: 12,
    /** Braking deceleration in m/s² when the brake is held while moving forward. */
    brakeDecel: 25,
    /** Handbrake deceleration in m/s² (applied in the direction of travel). */
    handbrakeDecel: 15,
    /** Constant rolling resistance in m/s². */
    rollingResistance: 0.4,
    /** Quadratic drag coefficient in 1/m. Deceleration = drag × speed². */
    dragCoefficient: 0.0008,
    /** Largest front-wheel angle in radians, reached at standstill. */
    maxSteerAngle: 0.6,
    /** How much speed reduces the steering angle. Higher means less steering at speed. */
    steerSpeedFalloff: 0.03,
    /** Distance between front and rear axles in metres. */
    wheelbase: 2.6,
    /** Extra yaw multiplier while the handbrake is held, for drift feel. */
    handbrakeYawBoost: 1.5,
    /**
     * Tyre grip limit: largest sideways acceleration in m/s² (about 1.2 g).
     * Caps the turn rate at speed so steering is not twitchy. The handbrake may exceed it by handbrakeYawBoost.
     */
    maxLateralAccel: 12,
    /** Speed below which the car is treated as stopped, in m/s. */
    stopSpeedEpsilon: 0.05,
  },

  /** Cockpit camera and look-around (starting values). */
  cockpit: {
    /** Driver eye height above the road in metres. */
    eyeHeight: 1.15,
    /** Resting camera tilt in radians. Slightly down, so more road and less sky is visible. */
    basePitch: -0.05,
    /** Driver eye position along the car's length (negative is forward), in metres. */
    eyeForward: -0.35,
    /** Driver seat offset across the car in metres. Negative is left: the car is left-hand drive. */
    eyeSide: -0.37,
    /** Largest look-around angle to either side in radians (about 69 degrees). */
    maxLookYaw: 1.2,
    /** How fast the look-around turns, in radians per second. */
    lookYawRate: 3,
    /** Largest nose-up or nose-down camera tilt from acceleration, in radians. */
    maxSwayPitch: 0.03,
    /** Largest camera lean from cornering, in radians. */
    maxSwayRoll: 0.04,
    /** Camera tilt per m/s² of acceleration, in radians. */
    accelPitchGain: 0.002,
    /** How quickly the sway follows the car's motion, per second. */
    swayRate: 8,
    /** Steering wheel rotation at full lock, in radians. */
    wheelMaxRotation: 2.6,
    /**
     * Gauge needle angle at zero, in radians (pointing lower-left). Full scale is the negative
     * of this (lower-right), so the needle sweeps clockwise through the top of the dial.
     */
    needleSweep: 2.36,
  },

  /**
   * Rear-view and side mirrors. One small rear-facing camera renders to a texture every
   * few frames; each mirror shows its own slice of that image. This costs one extra small
   * render instead of three.
   */
  mirrors: {
    /** Mirror texture size in pixels. Aspect 4:1 to cover the rear and both sides. */
    textureWidth: 512,
    textureHeight: 128,
    /** Vertical field of view of the rear camera in degrees (about 94 degrees across). */
    fov: 30,
    /** How far the mirrors can see, in metres. */
    far: 400,
    /** Render the mirror view once every this many frames (2 = 30 Hz at 60 FPS). */
    updateEveryFrames: 2,
    /** Rear camera position on the car, in metres: height and distance behind the centre. */
    cameraHeight: 1.25,
    cameraBack: 0.9,
    /** Rear camera tilt in radians. Slightly down, so the mirrors show road, not sky. */
    cameraPitch: -0.04,
  },
} as const;
