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

  /**
   * Manual gearbox (X / Z on the keyboard, UP / DOWN on the phone in tilt mode). The automatic
   * mode (the default) does not use any of this: it keeps the `vehicle` handling above.
   *
   * Engine rpm = wheel speed × gear ratio × final drive. Top speed of each gear at the 7500 rpm
   * limiter: 1st 47 km/h, 2nd 76, 3rd 103, 4th 126, 5th 148 (the car itself tops out at 126).
   */
  gearbox: {
    /** Gear ratios. 1st pulls hard but runs out early; 5th pulls gently but reaches top speed. */
    ratios: { R: 4.2, "1": 4.65, "2": 2.88, "3": 2.12, "4": 1.73, "5": 1.47 },
    /** Final drive ratio and wheel radius in metres (together they turn road speed into rpm). */
    finalDrive: 3.9,
    wheelRadius: 0.3,
    /** Idle speed, rev limiter (drive is cut above it) and full scale of the rev counter. */
    idleRpm: 850,
    limiterRpm: 7500,
    tachMaxRpm: 8000,
    /** The limiter lets the drive back in this many rpm below the limit (gives the bounce). */
    limiterHysteresis: 120,
    /** A downshift (or engaging a gear) that would spin the engine past this is refused. */
    maxEngageRpm: 8000,
    /** Reverse can only be engaged below this speed in m/s. */
    reverseEngageSpeed: 1.5,
    /** Pulling away the clutch slips: the engine revs to idle + throttle × this. */
    launchRpm: 2400,
    /**
     * Engine torque across the rev range, as a share of peak: [rpm, share] points, linear between.
     * Peak from 4000 to 5000 rpm, tailing off towards the limiter.
     */
    torqueCurve: [
      [0, 0.5],
      [850, 0.55],
      [2000, 0.75],
      [4000, 1.0],
      [5000, 1.0],
      [6500, 0.88],
      [7500, 0.72],
    ] as ReadonlyArray<readonly [number, number]>,
    /**
     * Acceleration in m/s² per unit of gear ratio at peak torque, full throttle (torque × final
     * drive × efficiency ÷ (mass × wheel radius)). 1st: 4.65 × 1.9 ≈ 8.8 m/s²; 5th ≈ 2.8.
     */
    accelPerRatio: 1.9,
    /** Engine braking off the throttle in 1st near the limiter, in m/s²; less in higher gears. */
    engineBrakeAccel: 2.2,
    /** Throttle cut while a shift happens, in seconds. */
    shiftTime: 0.2,
    /** How long the "TOO FAST" refusal shows on the display, in seconds. */
    deniedTime: 1.0,
    /** How quickly the shown engine rpm follows the real one, per second (quick but smooth). */
    rpmFollowRate: 16,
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

  /**
   * Third-person chase camera (the default view; V switches to the cockpit). It follows from
   * behind and above, lags a little in turns and when the speed changes, and pulls in when a
   * building would come between it and the car.
   */
  chaseCamera: {
    /** Distance behind the car's centre at rest, in metres, and the extra distance at top speed. */
    distance: 6.5,
    distanceAtSpeed: 1.3,
    /** Camera height above the road at rest, and the extra height at top speed, in metres. */
    height: 2.4,
    heightAtSpeed: 0.25,
    /** The camera looks at a point this high above the car and this far ahead of its centre. */
    lookHeight: 1.2,
    lookAhead: 3.0,
    /** Vertical field of view as a share of the cockpit's, and the extra degrees at top speed. */
    fovScale: 0.86,
    fovAtSpeed: 7,
    /** How quickly the camera swings round behind the car in a turn, per second (two stages). */
    yawRate: 4.5,
    /** Metres of extra distance per m/s² of acceleration (braking pulls it in), and the limit. */
    accelGain: 0.09,
    maxAccelShift: 0.9,
    /** How quickly acceleration and the body's height are followed, per second. */
    accelRate: 3,
    heightRate: 6,
    /** Orbit speed while C is held with A or D, in radians per second. */
    orbitRate: 2.2,
    /** How close to a wall the camera may come, and its nearest distance to the car, in metres. */
    wallMargin: 0.4,
    minDistance: 2.2,
    /** How fast the camera backs out again once a building no longer blocks it, per second (it pulls in at once). */
    backOutRate: 2.5,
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
    /** Distance fog (a light blue haze): starts at `fogNear` metres and hides everything past `fogFar`. */
    fogNear: 100,
    fogFar: 340,
    /** Haze colour: the sky at the horizon and the fog, so far blocks fade into the sky. */
    skyColor: 0xc6def0,
  },

  /** Sunny sky, sunlight, shadows and tone mapping (see src/world/Sky.ts and CityWorld). */
  scene: {
    /** Sky colour straight up (deep blue); it fades to `world.skyColor` at the horizon. */
    skyZenith: 0x2c7fe0,
    /** Night sky straight up and at the horizon (also the night fog). */
    nightZenith: 0x03060f,
    nightHorizon: 0x14213a,
    /** Where the sun is: height above the horizon and compass turn from -Z towards -X, in radians. */
    sunElevation: 0.5,
    sunAzimuth: 0.75,
    /** Sun colour and brightness (warm), and the sky fill: blue from above, warm bounce from below. */
    sunColor: 0xfff0d6,
    sunIntensity: 3.2,
    skyLightColor: 0xb8dcff,
    groundBounceColor: 0xb09a6a,
    skyLightIntensity: 1.7,
    /** Moonlight at night: dim and blue. */
    moonColor: 0x9db4ff,
    moonIntensity: 0.25,
    nightSkyLightIntensity: 0.35,
    /** ACES filmic tone mapping exposure. */
    exposure: 1.05,
    /** Real-time sun shadows around the car. Off saves one depth pass per frame. */
    shadows: true,
    /** Shadow map size in pixels, and half the side of the square it covers around the car, in metres. */
    shadowMapSize: 2048,
    shadowHalfExtent: 45,
    /** Number of drifting clouds, and how fast they drift round the sky, in radians per second. */
    cloudCount: 10,
    cloudDrift: 0.004,
  },
} as const;
