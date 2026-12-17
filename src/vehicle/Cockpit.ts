import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GameConfig } from "../core/GameConfig";
import { clamp, gearFor, needleAngle, speedoFraction, tachFraction, toKmh } from "./CockpitMotion";
import {
  DashDisplay,
  type DashReadout,
  dialTexture,
  smallDialTexture,
  SPEEDO_FACE,
  TACH_FACE,
} from "./DashTextures";
import { MapScreen } from "./MapScreen";
import { applyMirrorSpan, MIRROR_SPANS, type MirrorSpan } from "./Mirrors";

/**
 * The cockpit layer. Only the driver's camera sees it; the mirror camera does not.
 * This stops the mirrors from rendering themselves and keeps the cabin out of the mirror view.
 */
export const COCKPIT_LAYER = 1;

/** Names of cockpit parts, so tests and other code can find them. */
export const CockpitPart = {
  dashboard: "dashboard",
  dashboardTop: "dashboard-top",
  bonnet: "bonnet",
  bonnetBulge: "bonnet-bulge",
  steeringWheel: "steering-wheel",
  wheelHub: "wheel-hub",
  binnacle: "binnacle",
  clusterHood: "cluster-hood",
  speedNeedle: "speed-needle",
  tachNeedle: "tach-needle",
  gearDisplay: "gear-display",
  centreScreen: "centre-screen",
  centreStack: "centre-stack",
  gearLever: "gear-lever",
  sunVisorLeft: "sun-visor-left",
  sunVisorRight: "sun-visor-right",
  pillarLeft: "pillar-left",
  pillarRight: "pillar-right",
  mirrorLeft: "mirror-left",
  mirrorRight: "mirror-right",
  mirrorRear: "mirror-rear",
} as const;

const COLORS = {
  dash: 0x3a3e44,
  dashUpper: 0x464b52,
  dashPad: 0x51575f,
  dashTrim: 0x9aa1a9,
  vent: 0x14161a,
  ventSlat: 0x4a5058,
  pillar: 0x5a6068,
  headliner: 0xa3a6aa,
  visor: 0x8d9095,
  door: 0x474d55,
  doorCap: 0x5f666f,
  chrome: 0xb9c0c7,
  console: 0x34383d,
  body: 0xa1342a,
  bodyDark: 0x8e2c23,
  cowl: 0x1d2024,
  wheel: 0x23262a,
  wheelPad: 0x30343a,
  wheelMarker: 0xb08a3e,
  gaugeFace: 0x0c0f12,
  gaugeRing: 0xaab3bb,
  needle: 0xff6a2a,
  clusterBack: 0x0d1013,
  display: 0x06121c,
  screenFrame: 0x15171a,
  screen: 0x13283a,
  screenRoad: 0x5d6b78,
  screenCar: 0x4fc3f7,
  knob: 0x202326,
  mirrorHousing: 0x24272b,
  mirrorTint: 0xe4eaef,
  mirrorBlank: 0x56606a,
} as const;

/** Warning lamps on the dashboard display. Turn signal lamps are passed lit or dark as they flash. */
export interface CockpitIndicators {
  readonly headlights: boolean;
  readonly handbrake: boolean;
  readonly horn: boolean;
  readonly signalLeft: boolean;
  readonly signalRight: boolean;
  readonly damaged: boolean;
}

/**
 * Lit material for cabin parts. A little self-light stands in for light bouncing round the
 * cabin, so the interior reads as grey plastic instead of black shapes.
 */
function interior(color: number, glow = 0.35): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: glow });
}

/** Unlit material for things that light up (gauges, screens), optionally with a picture. */
function backlit(color: number, map: THREE.Texture | null = null): THREE.MeshBasicMaterial {
  return map ? new THREE.MeshBasicMaterial({ map }) : new THREE.MeshBasicMaterial({ color });
}

/**
 * A box with rounded edges and corners, for moulded plastic and padded parts.
 * The radius is kept under half the smallest side. `segments` sets how smooth the rounding
 * is (1 is a soft chamfer, 2 is round); small parts use 1 to keep the triangle count low.
 */
function roundedBox(width: number, height: number, depth: number, radius: number, segments = 1): THREE.BufferGeometry {
  const r = Math.min(radius, Math.min(width, height, depth) / 2 - 0.0005);
  return new RoundedBoxGeometry(width, height, depth, segments, Math.max(r, 0.0005));
}

/** Smooth normals across gentle curves, keeping sharp edges (extruded shapes come out faceted). */
function smooth(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  return toCreasedNormals(geometry, Math.PI / 5);
}

/**
 * Extrude a side profile across the car. The shape is drawn with shape-x = distance forward
 * (towards the windscreen) and shape-y = height; the result spans `width` metres to the right
 * of x = 0, with shape-x = 0 at z = 0. Place it with `position` (x of its left end, 0, z of its front).
 */
function sideProfile(shape: THREE.Shape, width: number, curveSegments = 6): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false, curveSegments });
  // +90 degrees about Y maps shape-x to -z (forward) and the extrusion depth to +x.
  geometry.rotateY(Math.PI / 2);
  return smooth(geometry);
}

/** Where the driver's controls sit, in car-local metres (x is set to the seat side). */
const WHEEL_CENTRE = { y: 0.89, z: -0.74, tilt: -0.45, radius: 0.18, tube: 0.026 } as const;
const CLUSTER = { y: 0.905, z: -1.03, tilt: -0.2, width: 0.46, height: 0.12 } as const;

/**
 * Low-poly interior and bonnet seen from the driver's seat, modelled on a classic sports-car
 * cabin: a long dashboard with a hooded instrument cluster, a four-spoke wheel, a centre
 * stack with vents and a screen, a console with a gear lever, and sun visors. Parts are
 * moulded rather than boxy: rounded boxes, a rolled dashboard edge, an arched cluster brow,
 * round pillars and a crowned bonnet.
 *
 * Right-hand drive: the driver, the steering wheel and the gauges are on the right
 * (x = GameConfig.cockpit.eyeSide), and the car keeps to the left of the road.
 * Coordinates are local to the car: the driver looks towards -Z, x is to the right,
 * and y = 0 is the road.
 *
 * Layout rule: nothing may block the road ahead between 10 degrees above the horizon and
 * 8 degrees below it, across ±30 degrees left and right of the driver's eyes.
 * `tests/unit/CockpitView.test.ts` checks this, and checks that the mirrors and gauges can be seen.
 */
export class Cockpit {
  /** Everything in the cockpit, to be added to the car's object. */
  readonly group = new THREE.Group();

  private readonly wheelPivot = new THREE.Group();
  private readonly speedNeedle = new THREE.Group();
  private readonly tachNeedle = new THREE.Group();
  private readonly display = new DashDisplay();
  /** Live street map on the centre screen. */
  private readonly map = new MapScreen(GameConfig.world.citySeed);
  private indicators: CockpitIndicators = {
    headlights: false,
    handbrake: false,
    horn: false,
    signalLeft: false,
    signalRight: false,
    damaged: false,
  };
  private gear = "N";
  private kmh = 0;
  /** Cabin materials and their daytime self-light, dimmed at night. */
  private readonly cabinGlow: [THREE.MeshLambertMaterial, number][] = [];

  /**
   * @param mirrorTexture The rear camera image from `RearViewMirrors`. Without it the
   *   mirror glass is plain grey (used in tests).
   */
  constructor(mirrorTexture: THREE.Texture | null = null) {
    const side = GameConfig.cockpit.eyeSide;

    this.buildBody();
    this.buildDashboard(side);
    this.buildCabin();
    this.buildCentreStack();
    this.buildConsole();
    this.buildSteeringWheel(side);
    this.buildCluster(side);
    this.buildMirrors(mirrorTexture);

    this.speedNeedle.rotation.z = needleAngle(0);
    this.tachNeedle.rotation.z = needleAngle(tachFraction(0, 1, 0));

    const seen = new Set<THREE.Material>();
    this.group.traverse((object) => {
      object.layers.set(COCKPIT_LAYER);
      if (object instanceof THREE.Mesh && object.material instanceof THREE.MeshLambertMaterial) {
        const material = object.material;
        if (!seen.has(material)) {
          seen.add(material);
          this.cabinGlow.push([material, material.emissiveIntensity]);
        }
      }
    });
  }

  /** Dim the cabin at night. The gauges, display and screen stay lit, as they are backlit. */
  /** Move the centre-screen map with the car (world metres, physics heading). Call once per frame. */
  setMapPosition(x: number, z: number, heading: number, now: number): void {
    this.map.update(x, z, heading, now);
  }

  setNight(night: boolean): void {
    for (const [material, day] of this.cabinGlow) material.emissiveIntensity = night ? day * 0.25 : day;
  }

  /** What the digital display shows now: gear, speed and warning lights. */
  get readout(): DashReadout {
    return this.display.readout;
  }

  /**
   * Turn the wheel to match steering. A right turn (steer > 0) turns the wheel clockwise
   * as seen by the driver, which is a negative rotation about Z.
   */
  setSteer(steer: number): void {
    this.wheelPivot.rotation.z = -clamp(steer, -1, 1) * GameConfig.cockpit.wheelMaxRotation;
  }

  /** Move the gauge needles and update the gear and speed display, from speed (m/s) and throttle. */
  setInstruments(speed: number, throttle: number): void {
    const max = GameConfig.vehicle.maxForwardSpeed;
    this.speedNeedle.rotation.z = needleAngle(speedoFraction(speed));
    this.tachNeedle.rotation.z = needleAngle(tachFraction(speed, max, throttle));
    this.gear = gearFor(speed, max, throttle);
    this.kmh = toKmh(speed);
    this.refreshDisplay();
  }

  /** Light the warning lamps on the display: headlights on, handbrake held, horn sounding. */
  setIndicators(indicators: CockpitIndicators): void {
    this.indicators = { ...indicators };
    this.refreshDisplay();
  }

  private refreshDisplay(): void {
    this.display.show({ gear: this.gear, kmh: this.kmh, ...this.indicators });
  }

  // ---------------------------------------------------------------- body

  /** Bonnet with a centre bulge, front wings, and the dark strip at the windscreen base. */
  private buildBody(): void {
    const body = new THREE.MeshLambertMaterial({ color: COLORS.body });
    // Bonnet (hood): a crowned panel, 0.785 m high at the edges and 0.815 m on the centre line,
    // from 1.25 m to 2.45 m ahead. Mostly hidden by the tall dashboard.
    const crown = new THREE.Shape();
    crown.moveTo(-0.85, 0);
    crown.lineTo(0.85, 0);
    crown.lineTo(0.85, 0.065);
    crown.quadraticCurveTo(0, 0.125, -0.85, 0.065);
    crown.closePath();
    const bonnet = smooth(new THREE.ExtrudeGeometry(crown, { depth: 1.2, bevelEnabled: false, curveSegments: 8 }));
    this.addMesh(bonnet, body, 0, 0.72, -2.45).name = CockpitPart.bonnet;
    this.addMesh(
      roundedBox(0.9, 0.03, 0.9, 0.014),
      new THREE.MeshLambertMaterial({ color: COLORS.bodyDark }),
      0,
      0.812,
      -1.9,
    ).name = CockpitPart.bonnetBulge;
    // Wing (fender) crowns along the bonnet's edges.
    for (const x of [-0.79, 0.79]) {
      this.addMesh(roundedBox(0.12, 0.03, 1.1, 0.014), body, x, 0.8, -1.85);
    }
    const cowl = new THREE.MeshLambertMaterial({ color: COLORS.cowl });
    this.addMesh(roundedBox(1.72, 0.03, 0.08, 0.014), cowl, 0, 0.835, -1.28);
  }

  // ---------------------------------------------------------------- dashboard

  /**
   * The dashboard in three heights: a lower body across the car, an upper dash in front of
   * the passenger and the centre, and a hood over the instrument cluster in front of the
   * driver. The upper dash stops at the hood, so the cluster sits in its own recess.
   */
  private buildDashboard(side: number): void {
    // Lower body: top at 0.84 m, from 0.82 m to 1.22 m ahead of the car's centre.
    this.addMesh(roundedBox(1.76, 0.24, 0.4, 0.04, 2), interior(COLORS.dash), 0, 0.72, -1.02).name =
      CockpitPart.dashboard;
    // Knee panel under it, with a soft rolled lower edge.
    this.addMesh(roundedBox(1.76, 0.18, 0.2, 0.05), interior(COLORS.dash, 0.25), 0, 0.51, -0.92);

    // Upper dash: passenger side up to the cluster hood, and a short piece between hood and door.
    const hoodLeft = side - CLUSTER.width / 2 - 0.03;
    const hoodRight = side + CLUSTER.width / 2 + 0.03;
    const upper = interior(COLORS.dashUpper);
    const pad = interior(COLORS.dashPad, 0.4);
    const upperParts: [number, number][] = [
      [-0.88, hoodLeft],
      [hoodRight, 0.88],
    ];
    // Side profile of the upper dash (distance forward from z = -0.83, height): a flat face for
    // the vents, then a top that falls away gently towards the base of the windscreen.
    const upperShape = new THREE.Shape();
    upperShape.moveTo(0.04, 0.84);
    upperShape.lineTo(0.04, 0.95);
    upperShape.quadraticCurveTo(0.2, 0.952, 0.39, 0.925);
    upperShape.lineTo(0.39, 0.84);
    upperShape.closePath();
    // The lighter padded roll along its front edge, curling down towards the cabin.
    const rollShape = new THREE.Shape();
    rollShape.moveTo(0.09, 0.92);
    rollShape.lineTo(0.04, 0.92);
    rollShape.quadraticCurveTo(0, 0.92, 0, 0.938);
    rollShape.quadraticCurveTo(0, 0.957, 0.045, 0.957);
    rollShape.lineTo(0.09, 0.953);
    rollShape.closePath();
    for (const [x0, x1] of upperParts) {
      const width = x1 - x0;
      const top = this.addMesh(sideProfile(upperShape, width), upper, x0, 0, -0.83);
      top.name = CockpitPart.dashboardTop;
      this.addMesh(sideProfile(rollShape, width), pad, x0, 0, -0.83);
    }

    // Bright trim line across the dashboard face, like the stitched seam in the reference cabin.
    const trim = interior(COLORS.dashTrim, 0.5);
    this.addMesh(new THREE.BoxGeometry(1.7, 0.01, 0.01), trim, 0, 0.8, -0.818);
    this.addMesh(new THREE.BoxGeometry(hoodLeft + 0.86, 0.008, 0.008), trim, (hoodLeft - 0.86) / 2, 0.865, -0.866);

    // Vents: two in the middle, one at each end.
    for (const [x, w] of [
      [-0.16, 0.15],
      [0.02, 0.15],
      [-0.76, 0.12],
      [0.77, 0.1],
    ] as const) {
      this.addVent(x, 0.895, -0.868, w, 0.055);
    }

    // Glovebox lid on the passenger side, with a chrome catch.
    this.addMesh(roundedBox(0.46, 0.15, 0.014, 0.006), interior(COLORS.dash, 0.45), -0.5, 0.71, -0.817);
    this.addMesh(roundedBox(0.08, 0.018, 0.012, 0.006), interior(COLORS.chrome, 0.4), -0.5, 0.765, -0.811);

    // Hood over the cluster: an arched brow, open towards the driver, resting on two cheeks.
    // The arch's inside is 1.0075 m high in the middle (no lower, or it hides the dial tops)
    // and falls to about 0.92 m at the sides; its rounded front edge faces the driver.
    const hood = interior(COLORS.dashUpper, 0.3);
    const inner = 0.5;
    const outer = inner + 0.025;
    const halfSpan = Math.asin((CLUSTER.width / 2 + 0.05) / inner);
    const brow = new THREE.Shape();
    brow.absarc(0, -inner, outer, Math.PI / 2 - halfSpan, Math.PI / 2 + halfSpan, false);
    brow.absarc(0, -inner, inner, Math.PI / 2 + halfSpan, Math.PI / 2 - halfSpan, true);
    brow.closePath();
    const bevel = 0.008;
    const browGeometry = new THREE.ExtrudeGeometry(brow, {
      depth: 0.16 - 2 * bevel,
      curveSegments: 16,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: 0.006,
      bevelOffset: -0.006,
      bevelSegments: 2,
    });
    const cap = this.addMesh(smooth(browGeometry), hood, side, 1.0075, -1.08 + bevel);
    cap.name = CockpitPart.clusterHood;
    for (const x of [hoodLeft + 0.015, hoodRight - 0.015]) {
      this.addMesh(roundedBox(0.03, 0.11, 0.2, 0.012), hood, x, 0.895, -1.0);
    }
  }

  /** A dark vent with three bright slats. */
  private addVent(x: number, y: number, z: number, width: number, height: number): void {
    this.addMesh(roundedBox(width, height, 0.01, 0.004), interior(COLORS.vent, 0), x, y, z);
    const slat = interior(COLORS.ventSlat, 0.3);
    for (const dy of [-height / 4, 0, height / 4]) {
      this.addMesh(new THREE.BoxGeometry(width * 0.9, 0.005, 0.012), slat, x, y + dy, z + 0.004);
    }
  }

  // ---------------------------------------------------------------- cabin

  /** Windscreen pillars, roof line, sun visors and doors. */
  private buildCabin(): void {
    // Windscreen pillars (A-pillars): from the dashboard's outer corners up and back to the roof.
    // Seen from the driver's seat, the near (right) pillar is about 35 degrees right.
    const pillar = interior(COLORS.pillar);
    this.addBeam(new THREE.Vector3(-0.92, 0.86, -1.22), new THREE.Vector3(-0.8, 1.43, -0.84), 0.06, pillar).name =
      CockpitPart.pillarLeft;
    this.addBeam(new THREE.Vector3(0.92, 0.86, -1.22), new THREE.Vector3(0.8, 1.43, -0.84), 0.06, pillar).name =
      CockpitPart.pillarRight;

    // Roof: a light headliner with a slim, rounded header along the top of the windscreen.
    const headliner = interior(COLORS.headliner, 0.4);
    this.addMesh(roundedBox(1.62, 0.04, 0.08, 0.018), headliner, 0, 1.45, -0.86);
    this.addMesh(roundedBox(1.62, 0.03, 1.4, 0.012), headliner, 0, 1.475, -0.12);

    // Sun visors, folded up against the roof and tipped towards the driver.
    const visor = interior(COLORS.visor, 0.35);
    for (const [x, name] of [
      [0.47, CockpitPart.sunVisorRight],
      [-0.47, CockpitPart.sunVisorLeft],
    ] as const) {
      // Padded visor with well-rounded corners.
      const v = this.addMesh(roundedBox(0.5, 0.022, 0.18, 0.01, 2), visor, x, 1.395, -0.84);
      v.rotation.x = 0.55;
      v.name = name;
      // Hinge clip at the inner end.
      this.addMesh(roundedBox(0.03, 0.03, 0.03, 0.01), interior(COLORS.mirrorHousing, 0.2), x - Math.sign(x) * 0.3, 1.43, -0.9);
    }

    // Doors: inner panels with a lighter window sill, an armrest and a chrome handle.
    const door = interior(COLORS.door);
    const cap = interior(COLORS.doorCap);
    const chrome = interior(COLORS.chrome, 0.4);
    for (const x of [-1, 1]) {
      this.addMesh(roundedBox(0.05, 0.42, 1.5, 0.022), door, x * 0.87, 0.72, -0.15);
      // Window sill: a rounded roll along the top of the door.
      this.addMesh(roundedBox(0.09, 0.03, 1.5, 0.014, 2), cap, x * 0.86, 0.94, -0.15);
      // Padded armrest.
      this.addMesh(roundedBox(0.08, 0.05, 0.35, 0.022), cap, x * 0.82, 0.78, -0.1);
      this.addMesh(roundedBox(0.02, 0.03, 0.12, 0.009), chrome, x * 0.84, 0.86, -0.55);
      // Door pull: a curved grab handle above the armrest.
      const pull = this.addMesh(new THREE.TorusGeometry(0.06, 0.009, 6, 10, Math.PI), cap, x * 0.835, 0.81, -0.22);
      pull.rotation.y = Math.PI / 2;
    }
  }

  /** Centre stack under the middle vents: map screen, climate knobs and a hazard button. */
  private buildCentreStack(): void {
    const stack = this.addMesh(roundedBox(0.36, 0.38, 0.16, 0.03, 2), interior(COLORS.console, 0.3), -0.07, 0.62, -0.89);
    stack.name = CockpitPart.centreStack;

    const screen = new THREE.Group();
    screen.name = CockpitPart.centreScreen;
    screen.position.set(-0.07, 0.725, -0.795);
    screen.rotation.order = "YXZ";
    screen.rotation.set(-0.15, 0.3, 0);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.15, 0.02), interior(COLORS.screenFrame, 0.1));
    // The live map (16:9) when the browser can draw it; otherwise a plain screen.
    const display = new THREE.Mesh(new THREE.PlaneGeometry(0.224, 0.126), backlit(COLORS.screen, this.map.texture));
    display.position.z = 0.011;
    // Map: a road running up the screen with a side road, and the car as an arrow.
    const road = new THREE.Mesh(new THREE.PlaneGeometry(0.018, 0.126), backlit(COLORS.screenRoad));
    road.position.set(0.01, 0, 0.012);
    const sideRoad = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.012), backlit(COLORS.screenRoad));
    sideRoad.position.set(0.06, 0.025, 0.012);
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 0.014);
    arrowShape.lineTo(0.009, -0.01);
    arrowShape.lineTo(0, -0.005);
    arrowShape.lineTo(-0.009, -0.01);
    arrowShape.closePath();
    const arrow = new THREE.Mesh(new THREE.ShapeGeometry(arrowShape), backlit(COLORS.screenCar));
    arrow.position.set(0.01, -0.03, 0.013);
    // The simple drawn map stays only where there is no live map (unit tests without a browser).
    if (this.map.texture) screen.add(frame, display);
    else screen.add(frame, display, road, sideRoad, arrow);
    this.group.add(screen);

    // Three climate knobs and a red hazard button below the screen.
    const knob = interior(COLORS.knob, 0.2);
    for (const x of [-0.18, -0.07, 0.04]) {
      const k = this.addMesh(new THREE.CylinderGeometry(0.022, 0.024, 0.025, 12), knob, x, 0.585, -0.8);
      k.rotation.x = Math.PI / 2;
    }
    this.addMesh(new THREE.BoxGeometry(0.03, 0.02, 0.012), interior(0xc0392b, 0.5), -0.07, 0.535, -0.805);
  }

  /** Console between the seats with a gear lever in a chrome gate. */
  private buildConsole(): void {
    this.addMesh(roundedBox(0.26, 0.24, 0.8, 0.05, 2), interior(COLORS.console, 0.3), -0.07, 0.48, -0.42);
    const lever = new THREE.Group();
    lever.name = CockpitPart.gearLever;
    lever.position.set(-0.07, 0.6, -0.77);
    const gate = new THREE.Mesh(roundedBox(0.11, 0.01, 0.17, 0.004), interior(COLORS.chrome, 0.35));
    gate.position.y = 0.005;
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.05, 0.07, 10), interior(COLORS.vent, 0.2));
    boot.position.y = 0.045;
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.013, 0.16, 8), interior(COLORS.chrome, 0.3));
    stick.position.y = 0.15;
    // Tilted a little towards the driver, as gear levers are.
    stick.rotation.z = -0.08;
    const knobTop = new THREE.Mesh(new THREE.SphereGeometry(0.032, 14, 10), interior(COLORS.knob, 0.3));
    knobTop.position.set(0.012, 0.235, 0);
    lever.add(gate, boot, stick, knobTop);
    this.group.add(lever);
  }

  // ---------------------------------------------------------------- driver controls

  /**
   * Four-spoke steering wheel in front of the driver's seat, tilted back towards the dashboard.
   * The spokes run sideways and downwards, so the gauges are seen through the wheel's upper
   * opening. The tilt is on an outer group, so steering only spins the inner pivot.
   */
  private buildSteeringWheel(side: number): void {
    const mount = new THREE.Group();
    mount.position.set(side, WHEEL_CENTRE.y, WHEEL_CENTRE.z);
    mount.rotation.x = WHEEL_CENTRE.tilt;

    const material = interior(COLORS.wheel, 0.25);
    const r = WHEEL_CENTRE.radius;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(r, WHEEL_CENTRE.tube, 10, 40), material);
    rim.name = CockpitPart.steeringWheel;
    // Small marker at the top of the rim, so the wheel's turning is easy to see.
    const marker = new THREE.Mesh(
      new THREE.BoxGeometry(0.018, 0.03, 0.056),
      new THREE.MeshLambertMaterial({ color: COLORS.wheelMarker }),
    );
    marker.position.set(0, r, 0);
    // Hub with a raised centre pad.
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.068, 0.05, 16), material);
    hub.name = CockpitPart.wheelHub;
    hub.rotation.x = Math.PI / 2;
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.02, 16), interior(COLORS.wheelPad, 0.3));
    pad.rotation.x = Math.PI / 2;
    pad.position.z = 0.03;
    this.wheelPivot.add(rim, marker, hub, pad);

    // Spokes: two sideways (slightly down) and two downwards, from the hub to the rim.
    const inner = 0.055;
    const length = r - inner;
    for (const angle of [-0.2, Math.PI + 0.2, -1.15, -Math.PI + 1.15]) {
      const spoke = new THREE.Mesh(roundedBox(length, 0.034, 0.02, 0.009), material);
      const mid = inner + length / 2;
      spoke.position.set(Math.cos(angle) * mid, Math.sin(angle) * mid, 0);
      spoke.rotation.z = angle;
      this.wheelPivot.add(spoke);
    }
    mount.add(this.wheelPivot);

    // Steering column and its shroud, from the hub into the dashboard.
    const column = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.3, 8), material);
    column.rotation.x = Math.PI / 2;
    column.position.z = -0.17;
    const shroud = new THREE.Mesh(roundedBox(0.1, 0.08, 0.16, 0.03, 2), interior(COLORS.dash, 0.25));
    shroud.position.set(0, -0.02, -0.2);
    // Indicator and wiper stalks on each side of the column.
    const stalk = interior(COLORS.wheel, 0.25);
    for (const x of [-1, 1]) {
      const s = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, 0.13, 6), stalk);
      s.rotation.z = Math.PI / 2;
      s.position.set(x * 0.1, 0, -0.16);
      mount.add(s);
    }
    mount.add(column, shroud);

    this.group.add(mount);
  }

  /**
   * Instrument cluster in the hood behind the wheel, seen through the wheel's upper opening:
   * rev counter on the left, speedometer on the right, the digital gear and speed display
   * between them, and small fuel and temperature dials at the ends.
   */
  private buildCluster(side: number): void {
    const pod = new THREE.Group();
    pod.name = CockpitPart.binnacle;
    pod.position.set(side, CLUSTER.y, CLUSTER.z);
    // Tilt the face up towards the driver's eyes.
    pod.rotation.x = CLUSTER.tilt;

    const back = new THREE.Mesh(
      new THREE.BoxGeometry(CLUSTER.width, CLUSTER.height, 0.02),
      interior(COLORS.clusterBack, 0.15),
    );
    back.position.z = -0.012;
    pod.add(back);

    pod.add(this.buildGauge(-0.13, 0.052, this.tachNeedle, CockpitPart.tachNeedle, dialTexture(TACH_FACE)));
    pod.add(this.buildGauge(0.13, 0.052, this.speedNeedle, CockpitPart.speedNeedle, dialTexture(SPEEDO_FACE)));

    // Small dials: fuel (three-quarters full) and engine temperature (normal).
    const fuel = new THREE.Group();
    fuel.rotation.z = needleAngle(0.75);
    pod.add(this.buildGauge(-0.203, 0.022, fuel, "fuel-needle", smallDialTexture("E", "F", "FUEL")));
    const temp = new THREE.Group();
    temp.rotation.z = needleAngle(0.45);
    pod.add(this.buildGauge(0.203, 0.022, temp, "temp-needle", smallDialTexture("C", "H", "TEMP")));

    // Digital display: gear, km/h and the warning lights.
    const display = new THREE.Mesh(
      new THREE.PlaneGeometry(0.135, 0.0886),
      backlit(COLORS.display, this.display.texture),
    );
    display.name = CockpitPart.gearDisplay;
    display.position.set(0, 0, 0.002);
    pod.add(display);

    this.group.add(pod);
  }

  /**
   * One round gauge: a face (with numbers when a picture is given), a light rim and a needle.
   * Gauges use unlit (basic) materials so they look backlit.
   */
  private buildGauge(
    x: number,
    radius: number,
    needlePivot: THREE.Group,
    needleName: string,
    face: THREE.Texture | null,
  ): THREE.Group {
    const gauge = new THREE.Group();
    gauge.position.set(x, 0, 0.001);

    const dial = new THREE.Mesh(new THREE.CircleGeometry(radius, 32), backlit(COLORS.gaugeFace, face));
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.97, radius * 1.08, 32),
      backlit(COLORS.gaugeRing),
    );
    ring.position.z = 0.001;
    gauge.add(dial, ring);

    const needle = new THREE.Mesh(
      new THREE.BoxGeometry(radius * 0.07, radius * 0.85, 0.002),
      backlit(COLORS.needle),
    );
    // The needle's base sits on the pivot, so rotating the pivot swings it round the centre.
    needle.position.y = radius * 0.38;
    needlePivot.name = needleName;
    needlePivot.position.z = 0.004;
    needlePivot.add(needle);
    const cap = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.14, 12), backlit(COLORS.cowl));
    cap.position.z = 0.006;
    gauge.add(needlePivot, cap);
    return gauge;
  }

  // ---------------------------------------------------------------- mirrors

  /**
   * Door mirrors outside the windscreen pillars, and the rear-view mirror hanging from the
   * roof. Each glass faces the driver's eyes and shows its slice of the rear camera image.
   * The driver's (right) mirror is in the default view. The passenger's (left) mirror is
   * about 64 degrees left, outside the default view; hold C and steer left to look at it,
   * as in a real car.
   */
  private buildMirrors(texture: THREE.Texture | null): void {
    // Right door mirror, on the driver's side. Raised to clear the taller dashboard.
    this.addMirror(CockpitPart.mirrorRight, MIRROR_SPANS.right, texture, {
      position: new THREE.Vector3(1.0, 1.0, -1.02),
      yaw: -0.6,
      pitch: 0,
      glass: [0.2, 0.13],
    });
    // Left door mirror, on the passenger side.
    this.addMirror(CockpitPart.mirrorLeft, MIRROR_SPANS.left, texture, {
      position: new THREE.Vector3(-1.0, 1.0, -1.02),
      yaw: 0.95,
      pitch: 0,
      glass: [0.2, 0.13],
    });
    // Arms from the doors to the mirrors, under the glass so they do not cover the image.
    const housing = interior(COLORS.mirrorHousing, 0.2);
    for (const x of [-0.92, 0.92]) {
      this.addMesh(roundedBox(0.1, 0.025, 0.04, 0.011), housing, x, 0.915, -1.07);
    }

    // Rear-view mirror at the top centre of the windscreen, turned towards the driver.
    this.addMirror(CockpitPart.mirrorRear, MIRROR_SPANS.rear, texture, {
      // Placed so the whole mirror is on screen at 16:9 and it stays out of the clear view band.
      position: new THREE.Vector3(0.04, 1.33, -0.88),
      yaw: 0.56,
      pitch: 0.28,
      glass: [0.27, 0.075],
    });
    // Stem from the mirror up to the roof.
    this.addMesh(new THREE.CylinderGeometry(0.011, 0.014, 0.06, 8), housing, 0.04, 1.405, -0.88);
  }

  private addMirror(
    name: string,
    span: MirrorSpan,
    texture: THREE.Texture | null,
    placement: { position: THREE.Vector3; yaw: number; pitch: number; glass: readonly [number, number] },
  ): void {
    const [width, height] = placement.glass;
    const mount = new THREE.Group();
    mount.position.copy(placement.position);
    mount.rotation.order = "YXZ";
    // Positive pitch tips the glass down towards the driver's eyes.
    mount.rotation.set(placement.pitch, placement.yaw, 0);

    const geometry = new THREE.PlaneGeometry(width, height);
    applyMirrorSpan(geometry, span);
    const material = texture
      ? new THREE.MeshBasicMaterial({ map: texture, color: COLORS.mirrorTint })
      : new THREE.MeshBasicMaterial({ color: COLORS.mirrorBlank });
    const glass = new THREE.Mesh(geometry, material);
    glass.name = name;
    glass.position.z = 0.001;

    const housing = new THREE.Mesh(
      roundedBox(width + 0.03, height + 0.025, 0.05, 0.022, 2),
      interior(COLORS.mirrorHousing, 0.2),
    );
    housing.position.z = -0.027;
    mount.add(glass, housing);
    this.group.add(mount);
  }

  // ---------------------------------------------------------------- helpers

  private addMesh(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    this.group.add(mesh);
    return mesh;
  }

  /**
   * A round, trimmed beam of the given thickness from `start` to `end`, with rounded ends
   * (used for the windscreen pillars).
   */
  private addBeam(start: THREE.Vector3, end: THREE.Vector3, thickness: number, material: THREE.Material): THREE.Mesh {
    const radius = thickness / 2;
    const length = Math.max(start.distanceTo(end) - thickness, 0.001);
    const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 3, 10), material);
    mesh.position.copy(start).add(end).multiplyScalar(0.5);
    // The capsule's long axis is Y; turn it to point from start to end.
    const direction = end.clone().sub(start).normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
    this.group.add(mesh);
    return mesh;
  }
}
