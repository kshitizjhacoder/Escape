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

  /** Camera vertical field of view in degrees (used as-is on screens up to about 16:9). */
  cameraFov: 70,

  /**
   * Widest horizontal field of view in degrees. On wider screens the vertical field of
   * view shrinks so the picture is not stretched (a 2.2:1 window would otherwise show 113°).
   */
  maxHorizontalFov: 100,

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
    engineAccel: 8,
    /** Braking deceleration in m/s² when the brake is held while moving forward. */
    brakeDecel: 16,
    /**
     * Handbrake deceleration in m/s². It locks only the rear wheels, so it slows the car less
     * than the foot brake (all four wheels).
     */
    handbrakeDecel: 7,
    /** How fast gripping tyres cancel a sideways slide, in m/s². */
    tyreGrip: 14,
    /** The same with the rear wheels locked by the handbrake: the tail steps out and the car slides. */
    lockedRearGrip: 2.5,
    /** Constant rolling resistance in m/s². */
    rollingResistance: 0.4,
    /** Quadratic drag coefficient in 1/m. Deceleration = drag × speed². */
    dragCoefficient: 0.0008,
    /** Largest front-wheel angle in radians, reached at standstill. */
    maxSteerAngle: 0.42,
    /** How much speed reduces the steering angle. Higher means less steering at speed. */
    steerSpeedFalloff: 0.03,
    /** Distance between front and rear axles in metres. */
    wheelbase: 2.5,
    /**
     * Body behind the rear axle, in metres. With a 4.0 m body and 2.5 m wheelbase the front
     * overhang is 0.85 m. The rear axle is the point the car turns about while gripping.
     */
    rearOverhang: 0.65,
    /**
     * How fast the turning point moves between the rear axle (gripping) and the front axle
     * (handbrake: rear locked, tail swings out), in metres per second.
     */
    pivotShiftRate: 6,
    /** How quickly the tyres scrub off a spin from a knock, per second. */
    spinDamping: 3,
    /** Extra yaw multiplier while the handbrake is held, for drift feel. */
    handbrakeYawBoost: 1.8,
    /**
     * Tyre grip limit: largest sideways acceleration in m/s² (about 0.9 g).
     * Caps the turn rate at speed so steering is not twitchy. The handbrake may exceed it by handbrakeYawBoost.
     */
    maxLateralAccel: 9,
    /** Body size seen from above, in metres (for collisions: a rectangle, corners included). */
    bodyLength: 4.0,
    bodyWidth: 1.9,
    /** Speed below which the car is treated as stopped, in m/s. */
    stopSpeedEpsilon: 0.05,
  },

  /** Cockpit camera and look-around (starting values). */
  cockpit: {
    /** Driver eye height above the road in metres. */
    eyeHeight: 1.15,
    /** Resting camera tilt in radians. Slightly down, so more road and less sky is visible. */
    basePitch: -0.08,
    /** Driver eye position along the car's length (negative is forward), in metres. */
    eyeForward: -0.35,
    /** Driver seat offset across the car in metres. Positive is right: the car is right-hand drive. */
    eyeSide: 0.37,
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
    /** Full scale of the speedometer in km/h (the car tops out at about 126). */
    speedoMaxKmh: 160,
  },

  /** Headlights and horn. */
  lights: {
    /** Brightness of each headlight in candela while on. */
    headlightIntensity: 380,
    /** How far the headlights reach, in metres. */
    headlightRange: 90,
    /** Half-angle of each beam in radians, and how soft its edge is (0 hard, 1 soft). */
    headlightAngle: 0.42,
    headlightPenumbra: 0.55,
    /** Where the beams aim: this far ahead on the road, in metres. */
    headlightAim: 28,
  },
  horn: {
    /** The two notes of the horn, in hertz (a major third, like most car horns). */
    notes: [349, 440],
    /** Loudness from 0 to 1. */
    volume: 0.18,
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

  /**
   * City. Traffic drives on the left. Streets form an endless grid: streets along Z at
   * x = k × blockSize (the car starts on the one at x = 0) and streets along X at
   * z = (k + ½) × blockSize. Blocks of buildings are built around the car as it drives.
   */
  world: {
    /** Width of each lane in metres. There are two lanes, split by the centre line. */
    laneWidth: 3.5,
    /** Parking shoulder beyond each lane, before the kerb, in metres. */
    shoulderWidth: 1.5,
    /** Where the car starts: centre of the left lane (the car faces -Z, so its left is -X). */
    spawnX: -1.75,
    /** Distance between parallel streets, centre to centre, in metres. */
    blockSize: 100,
    /** Sidewalk width in metres. */
    sidewalkWidth: 4,
    /** Depth of the building lots along each street, in metres. */
    lotDepth: 30,
    /** City seed. The same seed always gives the same city. */
    citySeed: 20261217,
    /** Blocks are built this many blocks around the car in each direction (4 → 9 × 9 blocks). */
    blockRadius: 4,
    /** At most this many new blocks are built per frame while driving, so frames stay smooth. */
    blocksPerFrame: 2,
    /** Streets, sidewalks, trees and lamps reach this far around their anchor, in metres. */
    streetHalfExtent: 500,
    /** Distance fog: starts at `fogNear` metres and hides everything past `fogFar`. */
    fogNear: 80,
    fogFar: 340,
    /** Sky and fog colour. */
    skyColor: 0xa9c2d8,
  },
} as const;
