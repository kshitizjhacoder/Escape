import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GameConfig } from "../core/GameConfig";
import { CABIN_TILE_METRES, cabinTexture, type CabinKind } from "./CabinTextures";
import { clamp, gearFor, needleAngle, speedoFraction, tachFraction, toKmh } from "./CockpitMotion";
import {
  DashDisplay,
  type DashReadout,
  dialTexture,
  smallDialTexture,
  SPEEDO_FACE,
  TACH_FACE,
} from "./DashTextures";
import { type MapPolice, MapScreen } from "./MapScreen";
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
  clusterGlass: "cluster-glass",
  speedNeedle: "speed-needle",
  tachNeedle: "tach-needle",
  fuelNeedle: "fuel-needle",
  tempNeedle: "temp-needle",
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

/**
 * Cabin colours: a late-1980s sports-car interior. Dark charcoal leather on top (it does not
 * reflect in the windscreen), lighter graphite plastic below, cognac leather inserts, light
 * grey cloth overhead, and satin chrome on the bezels, vent tips and handles.
 */
const COLORS = {
  upper: 0x2f3136,
  roll: 0x34363b,
  hood: 0x232528,
  lower: 0x565a61,
  stack: 0x36393e,
  satin: 0x18191c,
  ventHole: 0x08090a,
  louvre: 0x2c2e32,
  cognac: 0x8a5634,
  cloth: 0xb4afa6,
  pillar: 0xa29d94,
  visor: 0xaaa59c,
  door: 0x4c5056,
  chrome: 0xc4c9ce,
  brushed: 0x9fa5ab,
  body: 0xa1342a,
  bodyDark: 0x8e2c23,
  cowl: 0x1d2024,
  wheel: 0x1d1e21,
  badge: 0x8f1d1d,
  gaugeFace: 0x0c0f12,
  needle: 0xff5a1f,
  needleCap: 0x1b1c1f,
  clusterBack: 0x0d0e10,
  display: 0x06121c,
  screen: 0x13283a,
  screenRoad: 0x5d6b78,
  screenCar: 0x4fc3f7,
  mirrorHousing: 0x202226,
  mirrorTint: 0xe4eaef,
  mirrorBlank: 0x56606a,
  hazard: 0xc0392b,
  /** Switch and knob markings: printed by day, lit amber at night. */
  lampDay: 0x9c8a74,
  lampNight: 0xffa53a,
  /** Gauge faces are tinted warm at night, so white markings glow orange. */
  dialNight: 0xffc58a,
} as const;

/** Warning lamps on the dashboard display. Turn signal lamps are passed lit or dark as they flash. */
export interface CockpitIndicators {
  readonly headlights: boolean;
  readonly handbrake: boolean;
  readonly horn: boolean;
  readonly signalLeft: boolean;
  readonly signalRight: boolean;
  readonly damaged: boolean;
  /** Tank nearly empty: amber fuel pump lamp. */
  readonly lowFuel: boolean;
  /** Engine not running: red battery and oil lamps. */
  readonly engineOff: boolean;
}

/** What the engine is doing, for the rev counter and the display. */
export type EngineState = "off" | "cranking" | "running";

const ENGINE_MESSAGE: Record<EngineState, string> = {
  off: "ENGINE OFF",
  cranking: "STARTING",
  running: "",
};

/** The manual gearbox's gear and revs, for the display and rev counter (see `Gearbox`). */
export interface ManualGearReading {
  readonly gear: string;
  /** Rev counter position, 0 to 1. */
  readonly rpmFraction: number;
  /** A shift was just refused: the display says TOO FAST for a moment. */
  readonly denied: boolean;
}

type CabinMaterial = THREE.MeshLambertMaterial | THREE.MeshPhongMaterial;

/** Materials whose texture is laid on by position (`boxUV`), so the grain has the same size everywhere. */
const projected = new WeakSet<THREE.Material>();

/**
 * Lit material for cabin parts. A little self-light stands in for light bouncing round the
 * cabin, so the interior reads as trim instead of black shapes. With a texture kind, the
 * surface gets that grain (leather, plastic, cloth or brushed metal).
 */
function makeInterior(color: number, glow = 0.35, kind: CabinKind | null = null): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: glow });
  if (kind) {
    const map = cabinTexture(kind);
    material.map = map;
    material.emissiveMap = map;
    projected.add(material);
  }
  return material;
}

/** Shiny material for chrome and satin metal: it catches the sun as a highlight. */
function makeMetal(color: number, glow = 0.4, shininess = 70, kind: CabinKind | null = null): THREE.MeshPhongMaterial {
  const material = new THREE.MeshPhongMaterial({
    color,
    emissive: color,
    emissiveIntensity: glow,
    specular: 0xffffff,
    shininess,
  });
  if (kind) {
    const map = cabinTexture(kind);
    material.map = map;
    material.emissiveMap = map;
    projected.add(material);
  }
  return material;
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
 * Lay a repeating texture on by position: each vertex takes the two coordinates across its
 * normal (like a box projection), in tiles of CABIN_TILE_METRES. Grain then has the same
 * size on a big dashboard as on a small knob.
 */
function boxUV(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals();
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const uv = new Float32Array(position.count * 2);
  const k = 1 / CABIN_TILE_METRES;
  for (let i = 0; i < position.count; i += 1) {
    const nx = Math.abs(normal.getX(i));
    const ny = Math.abs(normal.getY(i));
    const nz = Math.abs(normal.getZ(i));
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    let u: number;
    let v: number;
    if (nx >= ny && nx >= nz) [u, v] = [z, y];
    else if (ny >= nz) [u, v] = [x, z];
    else [u, v] = [x, y];
    uv[i * 2] = u * k;
    uv[i * 2 + 1] = v * k;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geometry;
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

/**
 * Static parts that share a material, collected and merged into one mesh per material, so
 * the many small trim pieces (vent louvres, switches, bezels) cost a few draw calls.
 */
class MergedParts {
  private readonly parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  /** Add a part at (x, y, z), turned by the given angles (radians, Euler order XYZ). */
  add(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
    const matrix = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
      new THREE.Vector3(1, 1, 1),
    );
    const flat = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    flat.applyMatrix4(matrix);
    if (!flat.hasAttribute("normal")) flat.computeVertexNormals();
    // Keep only the attributes every part has, so they can be merged.
    const part = new THREE.BufferGeometry();
    part.setAttribute("position", flat.getAttribute("position"));
    part.setAttribute("normal", flat.getAttribute("normal"));
    part.setAttribute(
      "uv",
      flat.hasAttribute("uv") ? flat.getAttribute("uv") : new THREE.BufferAttribute(new Float32Array(flat.getAttribute("position").count * 2), 2),
    );
    const list = this.parts.get(material) ?? [];
    list.push(part);
    this.parts.set(material, list);
  }

  /** Merge what was added into one mesh per material and add the meshes to `parent`. */
  flush(parent: THREE.Object3D, name = ""): void {
    for (const [material, list] of this.parts) {
      const merged = mergeGeometries(list, false);
      if (!merged) continue;
      if (projected.has(material)) boxUV(merged);
      const mesh = new THREE.Mesh(merged, material);
      if (name) mesh.name = name;
      parent.add(mesh);
    }
    this.parts.clear();
  }
}

/** Where the driver's controls sit, in car-local metres (x is set to the seat side). */
const WHEEL_CENTRE = { y: 0.89, z: -0.74, tilt: -0.45, radius: 0.18, tube: 0.026 } as const;
const CLUSTER = { y: 0.905, z: -1.03, tilt: -0.2, width: 0.46, height: 0.12 } as const;
/** Map screen pod on top of the centre of the dashboard, turned towards the driver. */
const SCREEN = { x: -0.03, y: 0.902, z: -0.834, pitch: -0.3, yaw: 0.42 } as const;

/**
 * Low-poly interior and bonnet seen from the driver's seat, modelled on a late-1980s sports
 * car: a two-tone dashboard (dark leather top, lighter moulded plastic below) with a hooded
 * instrument cluster behind glass, a stitched leather four-spoke wheel with a padded horn
 * pad, chrome-tipped vents, a map screen in a pod on top of the centre, a centre stack with
 * climate knobs, switches and a cassette radio, a console with a gear lever, cloth headliner
 * and sun visors, and doors with cognac leather inserts.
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
  private readonly fuelNeedle = new THREE.Group();
  private readonly display = new DashDisplay();
  /** Live street map on the centre screen. */
  private readonly map = new MapScreen(GameConfig.world.citySeed);
  /** Static trim merged per material (see `MergedParts`). */
  private readonly trim = new MergedParts();
  private indicators: CockpitIndicators = {
    headlights: false,
    handbrake: false,
    horn: false,
    signalLeft: false,
    signalRight: false,
    damaged: false,
    lowFuel: false,
    engineOff: false,
  };
  private engine: EngineState = "running";
  /** Counts rev counter updates while cranking, for the needle's flicker. */
  private crankStep = 0;
  private gear = "N";
  private gearMode: "A" | "M" = "A";
  private shiftDenied = false;
  private kmh = 0;
  /** Cabin materials and their daytime self-light, dimmed at night. */
  private readonly cabinGlow: [CabinMaterial, number][] = [];
  /** Gauge faces and the display: white by day, tinted amber at night. */
  private readonly dials: THREE.MeshBasicMaterial[] = [];
  /** Switch markings: printed by day, lit amber at night. */
  private readonly lamps = new THREE.MeshBasicMaterial({ color: COLORS.lampDay });
  /** The map screen: dimmed a little at night so it does not dazzle. */
  private readonly screenMaterial = backlit(COLORS.screen, this.map.texture);
  /** One material per look, shared by every part that has it, so parts can be merged. */
  private readonly materials = new Map<string, CabinMaterial>();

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
    this.buildMapScreen();
    this.buildConsole();
    this.buildSteeringWheel(side);
    this.buildCluster(side);
    this.buildMirrors(mirrorTexture);
    this.trim.flush(this.group);

    this.speedNeedle.rotation.z = needleAngle(0);
    this.tachNeedle.rotation.z = needleAngle(tachFraction(0, 1, 0));
    this.setFuel(0.75);

    const seen = new Set<THREE.Material>();
    this.group.traverse((object) => {
      object.layers.set(COCKPIT_LAYER);
      if (!(object instanceof THREE.Mesh)) return;
      const material: unknown = object.material;
      if (
        (material instanceof THREE.MeshLambertMaterial || material instanceof THREE.MeshPhongMaterial) &&
        !seen.has(material)
      ) {
        seen.add(material);
        this.cabinGlow.push([material, material.emissiveIntensity]);
      }
    });
  }

  /**
   * Move the centre-screen map with the car (world metres, physics heading) and show the police
   * on it. Call once per frame.
   */
  setMapPosition(
    x: number,
    z: number,
    heading: number,
    now: number,
    police: readonly MapPolice[] = [],
    traffic: readonly { x: number; z: number }[] = [],
  ): void {
    this.map.update(x, z, heading, now, police, traffic);
  }

  /**
   * Dim the cabin at night. The gauges, display and screen stay lit, as they are backlit;
   * at night the dials and the switch markings glow amber.
   */
  setNight(night: boolean): void {
    for (const [material, day] of this.cabinGlow) material.emissiveIntensity = night ? day * 0.25 : day;
    for (const dial of this.dials) dial.color.setHex(night ? COLORS.dialNight : 0xffffff);
    this.lamps.color.setHex(night ? COLORS.lampNight : COLORS.lampDay);
    if (this.map.texture) this.screenMaterial.color.setHex(night ? 0x9a9a9a : 0xffffff);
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

  /**
   * Move the gauge needles and update the gear and speed display, from speed (m/s) and throttle.
   * With `manual` (the manual gearbox) the gear and the rev counter come from the gearbox;
   * without it the automatic display works them out from the speed, as always.
   */
  setInstruments(speed: number, throttle: number, manual?: ManualGearReading): void {
    const max = GameConfig.vehicle.maxForwardSpeed;
    this.speedNeedle.rotation.z = needleAngle(speedoFraction(speed));
    this.tachNeedle.rotation.z = needleAngle(this.revFraction(speed, max, throttle, manual?.rpmFraction));
    this.gear = manual ? manual.gear : gearFor(speed, max, throttle);
    this.gearMode = manual ? "M" : "A";
    this.shiftDenied = manual?.denied ?? false;
    this.kmh = toKmh(speed);
    this.refreshDisplay();
  }

  /** Point the fuel gauge: 0 is empty (E), 1 is full (F). */
  setFuel(fraction: number): void {
    this.fuelNeedle.rotation.z = needleAngle(clamp(fraction, 0, 1));
  }

  /**
   * Tell the dashboard what the engine is doing. Off: the rev counter rests at zero and the
   * display says ENGINE OFF. Cranking: the needle flickers low and the display says STARTING.
   */
  setEngine(state: EngineState): void {
    if (state === this.engine) return;
    this.engine = state;
    this.crankStep = 0;
    if (state === "off") this.tachNeedle.rotation.z = needleAngle(0);
    this.refreshDisplay();
  }

  /** Light the warning lamps on the display: headlights on, handbrake held, horn sounding. */
  setIndicators(indicators: CockpitIndicators): void {
    this.indicators = { ...indicators };
    this.refreshDisplay();
  }

  /** Rev counter position for the engine state: zero when off, a low flicker while cranking. */
  private revFraction(speed: number, max: number, throttle: number, manualRpm?: number): number {
    if (this.engine === "off") return 0;
    if (this.engine === "cranking") {
      this.crankStep += 1;
      // A repeatable jitter between about 300 and 1100 rpm, like a starter turning the engine.
      const jitter = Math.abs(Math.sin(this.crankStep * 12.9898) * 43758.5453) % 1;
      return 0.04 + jitter * 0.1;
    }
    return manualRpm ?? tachFraction(speed, max, throttle);
  }

  private refreshDisplay(): void {
    const message = ENGINE_MESSAGE[this.engine] || (this.shiftDenied ? "TOO FAST" : "");
    this.display.show({ gear: this.gear, gearMode: this.gearMode, kmh: this.kmh, ...this.indicators, message });
  }

  // ---------------------------------------------------------------- body

  /** Bonnet with a centre bulge, front wings, and the dark strip at the windscreen base. */
  private buildBody(): void {
    // Gloss paint: a soft highlight from the sky runs along the bonnet.
    const body = new THREE.MeshPhongMaterial({ color: COLORS.body, specular: 0x3a3a3a, shininess: 28 });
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
      new THREE.MeshPhongMaterial({ color: COLORS.bodyDark, specular: 0x3a3a3a, shininess: 28 }),
      0,
      0.812,
      -1.9,
    ).name = CockpitPart.bonnetBulge;
    // Wing (fender) crowns along the bonnet's edges.
    for (const x of [-0.79, 0.79]) {
      this.trim.add(roundedBox(0.12, 0.03, 1.1, 0.014), body, x, 0.8, -1.85);
    }
    const cowl = new THREE.MeshLambertMaterial({ color: COLORS.cowl });
    this.trim.add(roundedBox(1.72, 0.03, 0.08, 0.014), cowl, 0, 0.835, -1.28);
  }

  // ---------------------------------------------------------------- dashboard

  /**
   * The dashboard in three heights: a lower body across the car, an upper dash in front of
   * the passenger and the centre, and a hood over the instrument cluster in front of the
   * driver. The upper dash stops at the hood, so the cluster sits in its own recess.
   * Two-tone: dark leather on top and lighter moulded plastic below, split by a brushed strip.
   */
  private buildDashboard(side: number): void {
    const lower = this.interior(COLORS.lower, 0.32, "grain");
    // Lower body: top at 0.84 m, from 0.82 m to 1.22 m ahead of the car's centre.
    this.addMesh(roundedBox(1.76, 0.24, 0.4, 0.04, 2), lower, 0, 0.72, -1.02).name = CockpitPart.dashboard;
    // Knee panel under it, with a soft rolled lower edge.
    this.trim.add(roundedBox(1.76, 0.18, 0.2, 0.05), this.interior(COLORS.lower, 0.24, "grain"), 0, 0.51, -0.92);

    // Upper dash: passenger side up to the cluster hood, and a short piece between hood and door.
    const hoodLeft = side - CLUSTER.width / 2 - 0.03;
    const hoodRight = side + CLUSTER.width / 2 + 0.03;
    const upper = this.interior(COLORS.upper, 0.36, "leather");
    const pad = this.interior(COLORS.roll, 0.34, "leather");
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
    // The padded roll along its front edge, curling down towards the cabin.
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
      this.trim.add(sideProfile(rollShape, width), pad, x0, 0, -0.83);
    }

    // Brushed metal strip where the dark top meets the lighter lower dash, with a dark shadow
    // line above it; and a thin seam under the padded roll.
    const brushed = this.metal(COLORS.brushed, 0.45, 50, "brushed");
    const seam = this.interior(COLORS.satin, 0.25);
    this.trim.add(roundedBox(1.66, 0.016, 0.008, 0.003), brushed, -0.01, 0.8, -0.816);
    this.trim.add(new THREE.BoxGeometry(1.66, 0.004, 0.006), seam, -0.01, 0.81, -0.816);
    this.trim.add(new THREE.BoxGeometry(hoodLeft + 0.86, 0.004, 0.006), seam, (hoodLeft - 0.86) / 2, 0.918, -0.868);

    // Vents at each end of the upper dash, square to the cabin.
    this.addVent(-0.76, 0.888, -0.868, 0.12, 0.05);
    this.addVent(0.77, 0.888, -0.868, 0.1, 0.05);

    // Glovebox lid on the passenger side, with a chrome catch and a stitched cognac panel.
    this.trim.add(roundedBox(0.46, 0.15, 0.014, 0.006), this.interior(COLORS.lower, 0.4, "grain"), -0.5, 0.71, -0.817);
    this.trim.add(roundedBox(0.08, 0.018, 0.012, 0.006), this.metal(COLORS.chrome, 0.4), -0.5, 0.765, -0.811);

    // Hood over the cluster: an arched brow, open towards the driver, resting on two cheeks.
    // The arch's inside is 1.0075 m high in the middle (no lower, or it hides the dial tops)
    // and falls to about 0.92 m at the sides; its rounded front edge faces the driver.
    const hood = this.interior(COLORS.hood, 0.3, "leather");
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
      this.trim.add(roundedBox(0.03, 0.11, 0.2, 0.012), hood, x, 0.895, -1.0);
    }
  }

  /**
   * A vent: a satin black surround, a dark opening, four louvres with chrome front tips, and
   * a small chrome tab in the middle for aiming it.
   */
  private addVent(x: number, y: number, z: number, width: number, height: number): void {
    const surround = this.interior(COLORS.satin, 0.25);
    const hole = this.interior(COLORS.ventHole, 0);
    const louvre = this.interior(COLORS.louvre, 0.3);
    const chrome = this.metal(COLORS.chrome, 0.45, 90);
    this.trim.add(roundedBox(width + 0.018, height + 0.018, 0.014, 0.007), surround, x, y, z);
    this.trim.add(new THREE.PlaneGeometry(width, height), hole, x, y, z + 0.0072);
    const count = 4;
    for (let i = 0; i < count; i += 1) {
      const dy = ((i + 0.5) / count - 0.5) * height;
      // Louvres tipped a little down towards the cabin, each with a bright front edge.
      this.trim.add(new THREE.BoxGeometry(width * 0.96, 0.003, 0.012), louvre, x, y + dy, z + 0.012, -0.25);
      this.trim.add(new THREE.BoxGeometry(width * 0.96, 0.0024, 0.0016), chrome, x, y + dy - 0.0014, z + 0.0185);
    }
    this.trim.add(new THREE.BoxGeometry(0.01, 0.016, 0.006), chrome, x, y, z + 0.021);
  }

  // ---------------------------------------------------------------- cabin

  /** Windscreen pillars, roof line, sun visors and doors. */
  private buildCabin(): void {
    // Windscreen pillars (A-pillars), covered in the headliner cloth: from the dashboard's
    // outer corners up and back to the roof. The near (right) pillar is about 35 degrees right.
    const pillar = this.interior(COLORS.pillar, 0.35, "cloth");
    this.addBeam(new THREE.Vector3(-0.92, 0.86, -1.22), new THREE.Vector3(-0.8, 1.43, -0.84), 0.06, pillar).name =
      CockpitPart.pillarLeft;
    this.addBeam(new THREE.Vector3(0.92, 0.86, -1.22), new THREE.Vector3(0.8, 1.43, -0.84), 0.06, pillar).name =
      CockpitPart.pillarRight;

    // Roof: a cloth headliner with a slim, rounded header along the top of the windscreen.
    const headliner = this.interior(COLORS.cloth, 0.4, "cloth");
    this.trim.add(roundedBox(1.62, 0.04, 0.08, 0.018), headliner, 0, 1.45, -0.86);
    this.trim.add(roundedBox(1.62, 0.03, 1.4, 0.012), headliner, 0, 1.475, -0.12);

    // Sun visors, folded up against the roof and tipped towards the driver.
    const visor = this.interior(COLORS.visor, 0.35, "cloth");
    const clip = this.interior(COLORS.satin, 0.25);
    for (const [x, name] of [
      [0.47, CockpitPart.sunVisorRight],
      [-0.47, CockpitPart.sunVisorLeft],
    ] as const) {
      // Padded visor with well-rounded corners.
      const v = this.addMesh(roundedBox(0.5, 0.022, 0.18, 0.01, 2), visor, x, 1.395, -0.84);
      v.rotation.x = 0.55;
      v.name = name;
      // Hinge clip at the inner end.
      this.trim.add(roundedBox(0.03, 0.03, 0.03, 0.01), clip, x - Math.sign(x) * 0.3, 1.43, -0.9);
    }

    // Doors: graphite panels with a dark leather sill, a stitched cognac leather insert,
    // a cognac armrest, a chrome handle and a dark grab handle.
    const door = this.interior(COLORS.door, 0.33, "grain");
    const sill = this.interior(COLORS.upper, 0.32, "leather");
    const cognac = this.interior(COLORS.cognac, 0.3, "leather");
    const chrome = this.metal(COLORS.chrome, 0.4);
    const seam = this.interior(COLORS.satin, 0.25);
    for (const x of [-1, 1]) {
      this.trim.add(roundedBox(0.05, 0.42, 1.5, 0.022), door, x * 0.87, 0.72, -0.15);
      // Window sill: a rounded roll along the top of the door.
      this.trim.add(roundedBox(0.09, 0.03, 1.5, 0.014, 2), sill, x * 0.86, 0.94, -0.15);
      // Leather insert with a dark seam round it.
      this.trim.add(roundedBox(0.012, 0.15, 0.95, 0.005), seam, x * 0.843, 0.83, -0.2);
      this.trim.add(roundedBox(0.012, 0.135, 0.935, 0.005), cognac, x * 0.84, 0.83, -0.2);
      // Padded armrest.
      this.trim.add(roundedBox(0.08, 0.05, 0.35, 0.022), cognac, x * 0.82, 0.76, -0.1);
      this.trim.add(roundedBox(0.02, 0.03, 0.12, 0.009), chrome, x * 0.835, 0.9, -0.62);
      // Door pull: a curved grab handle above the armrest.
      this.trim.add(new THREE.TorusGeometry(0.06, 0.009, 6, 12, Math.PI), seam, x * 0.83, 0.79, -0.22, 0, Math.PI / 2);
    }
  }

  /**
   * Centre stack below the middle of the dashboard: twin vents, a climate panel with three
   * chrome-ringed knobs, a row of switches with the hazard button, and a cassette radio.
   */
  private buildCentreStack(): void {
    const stack = this.addMesh(
      roundedBox(0.36, 0.41, 0.16, 0.03, 2),
      this.interior(COLORS.stack, 0.3, "grain"),
      -0.07,
      0.635,
      -0.89,
    );
    stack.name = CockpitPart.centreStack;
    const face = -0.81;

    this.addVent(-0.158, 0.772, face, 0.14, 0.046);
    this.addVent(0.018, 0.772, face, 0.14, 0.046);

    const satin = this.interior(COLORS.satin, 0.25);
    const chrome = this.metal(COLORS.chrome, 0.45, 90);
    const knob = this.interior(0x2a2b2e, 0.3);
    // Climate panel: three knobs in chrome rings, each with a lit pointer.
    this.trim.add(roundedBox(0.32, 0.064, 0.01, 0.004), satin, -0.07, 0.698, face);
    for (const x of [-0.17, -0.07, 0.03]) {
      this.trim.add(new THREE.CylinderGeometry(0.021, 0.023, 0.022, 18), knob, x, 0.698, face + 0.011, Math.PI / 2);
      this.trim.add(new THREE.TorusGeometry(0.0235, 0.0022, 3, 16), chrome, x, 0.698, face + 0.006);
      this.trim.add(new THREE.PlaneGeometry(0.003, 0.014), this.lamps, x, 0.705, face + 0.0225);
    }
    // Switch row: rocker switches with lit markings, and the red hazard button in the middle.
    this.trim.add(roundedBox(0.32, 0.034, 0.01, 0.004), satin, -0.07, 0.646, face);
    for (const x of [-0.19, -0.145, -0.1, -0.04, 0.005, 0.05]) {
      this.trim.add(new THREE.BoxGeometry(0.036, 0.022, 0.012), knob, x, 0.646, face + 0.008);
      this.trim.add(new THREE.PlaneGeometry(0.014, 0.003), this.lamps, x, 0.646, face + 0.0145);
    }
    this.trim.add(roundedBox(0.024, 0.022, 0.014, 0.005), this.interior(COLORS.hazard, 0.55), -0.07, 0.646, face + 0.008);
    // Cassette radio: faceplate, tape door with a chrome edge, lit frequency strip and two knobs.
    this.trim.add(roundedBox(0.3, 0.075, 0.012, 0.004), satin, -0.07, 0.565, face);
    this.trim.add(roundedBox(0.13, 0.03, 0.006, 0.002), this.interior(0x0c0d0e, 0.2), -0.07, 0.572, face + 0.008);
    this.trim.add(new THREE.BoxGeometry(0.13, 0.003, 0.004), chrome, -0.07, 0.556, face + 0.009);
    this.trim.add(new THREE.PlaneGeometry(0.07, 0.012), this.lamps, -0.07, 0.545, face + 0.0065);
    for (const x of [-0.185, 0.045]) {
      this.trim.add(new THREE.CylinderGeometry(0.013, 0.014, 0.018, 14), chrome, x, 0.565, face + 0.012, Math.PI / 2);
    }
  }

  /**
   * Map screen in a hooded pod on top of the middle of the dashboard, tipped up and turned
   * towards the driver, high enough that the gear lever never covers it.
   */
  private buildMapScreen(): void {
    const screen = new THREE.Group();
    screen.name = CockpitPart.centreScreen;
    screen.position.set(SCREEN.x, SCREEN.y, SCREEN.z);
    screen.rotation.order = "YXZ";
    screen.rotation.set(SCREEN.pitch, SCREEN.yaw, 0);

    const housingMaterial = this.interior(COLORS.upper, 0.3, "leather");
    const housing = new THREE.Mesh(boxUV(roundedBox(0.23, 0.132, 0.08, 0.02, 2)), housingMaterial);
    housing.position.z = -0.04;
    // A short visor over the screen against glare.
    const visor = new THREE.Mesh(boxUV(roundedBox(0.23, 0.012, 0.042, 0.005)), housingMaterial);
    visor.position.set(0, 0.061, 0.015);
    const bezel = new THREE.Mesh(roundedBox(0.204, 0.117, 0.008, 0.004), this.interior(COLORS.satin, 0.25));
    bezel.position.z = 0.002;
    // The live map (16:9) when the browser can draw it; otherwise a plain screen.
    const display = new THREE.Mesh(new THREE.PlaneGeometry(0.188, 0.106), this.screenMaterial);
    display.position.z = 0.0065;
    screen.add(housing, visor, bezel, display);
    if (!this.map.texture) {
      // Simple drawn map where there is no live map (unit tests without a browser):
      // a road running up the screen with a side road, and the car as an arrow.
      const road = new THREE.Mesh(new THREE.PlaneGeometry(0.016, 0.106), backlit(COLORS.screenRoad));
      road.position.set(0.01, 0, 0.007);
      const sideRoad = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.011), backlit(COLORS.screenRoad));
      sideRoad.position.set(0.055, 0.022, 0.007);
      const arrowShape = new THREE.Shape();
      arrowShape.moveTo(0, 0.013);
      arrowShape.lineTo(0.008, -0.009);
      arrowShape.lineTo(0, -0.004);
      arrowShape.lineTo(-0.008, -0.009);
      arrowShape.closePath();
      const arrow = new THREE.Mesh(new THREE.ShapeGeometry(arrowShape), backlit(COLORS.screenCar));
      arrow.position.set(0.01, -0.027, 0.0075);
      screen.add(road, sideRoad, arrow);
    }
    // Faint glass sheen over the screen.
    const glass = this.glassPane(0.188, 0.106);
    glass.position.z = 0.009;
    screen.add(glass);
    this.group.add(screen);
  }

  /** Console between the seats with a cognac armrest and a gear lever in a leather boot. */
  private buildConsole(): void {
    this.trim.add(roundedBox(0.26, 0.24, 0.8, 0.05, 2), this.interior(COLORS.stack, 0.3, "grain"), -0.07, 0.48, -0.42);
    this.trim.add(roundedBox(0.24, 0.05, 0.32, 0.022), this.interior(COLORS.cognac, 0.3, "leather"), -0.07, 0.62, -0.18);

    const lever = new THREE.Group();
    lever.name = CockpitPart.gearLever;
    lever.position.set(-0.07, 0.6, -0.77);
    const plate = new THREE.Mesh(roundedBox(0.12, 0.01, 0.18, 0.004), this.interior(COLORS.satin, 0.25));
    plate.position.y = 0.005;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.004, 4, 24), this.metal(COLORS.chrome, 0.4, 80));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.011;
    const leather = this.interior(COLORS.wheel, 0.3, "leather");
    const boot = new THREE.Mesh(boxUV(new THREE.CylinderGeometry(0.018, 0.048, 0.08, 16, 2)), leather);
    boot.position.y = 0.05;
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.012, 0.16, 10), this.metal(COLORS.chrome, 0.35, 90));
    stick.position.y = 0.15;
    // Tilted a little towards the driver, as gear levers are.
    stick.rotation.z = -0.08;
    const knobTop = new THREE.Mesh(boxUV(new THREE.SphereGeometry(0.032, 16, 10)), leather);
    knobTop.scale.y = 0.88;
    knobTop.position.set(0.012, 0.235, 0);
    // Chrome collar under the knob and a chrome cap on top.
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.016, 0.012, 14), this.metal(COLORS.chrome, 0.4, 90));
    collar.position.set(0.01, 0.203, 0);
    collar.rotation.z = -0.08;
    const top = new THREE.Mesh(new THREE.CircleGeometry(0.017, 18), this.metal(COLORS.chrome, 0.45, 90));
    top.rotation.x = -Math.PI / 2;
    top.position.set(0.012, 0.2635, 0);
    lever.add(plate, ring, boot, stick, collar, knobTop, top);
    this.group.add(lever);
  }

  // ---------------------------------------------------------------- driver controls

  /**
   * Four-spoke steering wheel in front of the driver's seat, tilted back towards the dashboard:
   * a stitched leather rim with a cognac band at the top, spokes with brushed inserts, and a
   * padded horn pad with a plain round badge. The spokes run sideways and downwards, so the
   * gauges are seen through the wheel's upper opening. The tilt is on an outer group, so
   * steering only spins the inner pivot.
   */
  private buildSteeringWheel(side: number): void {
    const mount = new THREE.Group();
    mount.position.set(side, WHEEL_CENTRE.y, WHEEL_CENTRE.z);
    mount.rotation.x = WHEEL_CENTRE.tilt;

    const r = WHEEL_CENTRE.radius;
    const rimGeometry = new THREE.TorusGeometry(r, WHEEL_CENTRE.tube, 10, 56);
    // u runs round the rim; repeat the leather 8 times so its grain is not stretched.
    const uv = rimGeometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i += 1) uv.setX(i, uv.getX(i) * 8);
    // Leather with a soft sheen, so the rim reads as round.
    const rimMaterial = makeMetal(0x242528, 0.3, 18);
    rimMaterial.specular.setHex(0x2a2a2a);
    rimMaterial.map = cabinTexture("rim");
    rimMaterial.emissiveMap = rimMaterial.map;
    const rim = new THREE.Mesh(rimGeometry, rimMaterial);
    rim.name = CockpitPart.steeringWheel;
    // Cognac leather band at the top of the rim, so the wheel's turning is easy to see.
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(r, WHEEL_CENTRE.tube * 1.06, 10, 5, 0.16),
      this.interior(COLORS.cognac, 0.35, "leather"),
    );
    band.rotation.z = Math.PI / 2 - 0.08;
    this.wheelPivot.add(rim, band);

    const parts = new MergedParts();
    const leather = this.interior(COLORS.wheel, 0.3, "leather");
    // Spokes: two sideways (slightly down) and two downwards, from the hub to the rim.
    const inner = 0.05;
    const length = r - inner;
    const brushed = this.metal(COLORS.brushed, 0.45, 60, "brushed");
    for (const angle of [-0.2, Math.PI + 0.2, -1.15, -Math.PI + 1.15]) {
      const mid = inner + length / 2;
      parts.add(roundedBox(length, 0.032, 0.018, 0.008), leather, Math.cos(angle) * mid, Math.sin(angle) * mid, 0, 0, 0, angle);
      if (Math.abs(Math.cos(angle)) > 0.9) {
        // Brushed insert along the sideways spokes.
        const insert = inner + 0.012 + (length * 0.6) / 2;
        parts.add(roundedBox(length * 0.6, 0.008, 0.004, 0.0015), brushed, Math.cos(angle) * insert, Math.sin(angle) * insert, 0.0095, 0, 0, angle);
      }
    }
    // Hub behind the pad, joining the spokes.
    parts.add(new THREE.CylinderGeometry(0.052, 0.058, 0.03, 20), this.interior(COLORS.satin, 0.25), 0, 0, -0.004, Math.PI / 2);
    // Round badge in the middle of the pad: chrome ring round a deep red enamel disc.
    parts.add(new THREE.TorusGeometry(0.0115, 0.0018, 4, 20), this.metal(COLORS.chrome, 0.45, 90), 0, 0, 0.0442);
    parts.add(new THREE.CircleGeometry(0.0112, 20), this.metal(COLORS.badge, 0.45, 60), 0, 0, 0.0452);
    parts.flush(this.wheelPivot);
    // Padded oval horn pad, wider than tall so it hides little of the gauges.
    const padGeometry = new THREE.SphereGeometry(1, 24, 12);
    padGeometry.scale(0.074, 0.048, 0.024);
    const pad = new THREE.Mesh(boxUV(padGeometry), this.interior(0x2a2b2f, 0.32, "leather"));
    pad.name = CockpitPart.wheelHub;
    pad.position.z = 0.021;
    this.wheelPivot.add(pad);
    mount.add(this.wheelPivot);

    // Steering column and its shroud, from the hub into the dashboard.
    const satin = this.interior(COLORS.satin, 0.25);
    const column = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.3, 10), satin);
    column.rotation.x = Math.PI / 2;
    column.position.z = -0.17;
    const shroud = new THREE.Mesh(boxUV(roundedBox(0.1, 0.08, 0.16, 0.03, 2)), this.interior(COLORS.stack, 0.28, "grain"));
    shroud.position.set(0, -0.02, -0.2);
    // Indicator and wiper stalks on each side of the column.
    for (const x of [-1, 1]) {
      const s = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, 0.13, 8), satin);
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
   * between them, and small fuel and temperature dials at the ends. Each dial has a chrome
   * bezel, and a glass pane with a faint sheen covers the lot.
   */
  private buildCluster(side: number): void {
    const pod = new THREE.Group();
    pod.name = CockpitPart.binnacle;
    pod.position.set(side, CLUSTER.y, CLUSTER.z);
    // Tilt the face up towards the driver's eyes.
    pod.rotation.x = CLUSTER.tilt;

    const back = new THREE.Mesh(
      new THREE.BoxGeometry(CLUSTER.width, CLUSTER.height, 0.02),
      this.interior(COLORS.clusterBack, 0.15),
    );
    back.position.z = -0.012;
    pod.add(back);

    const bezels = new MergedParts();
    pod.add(this.buildGauge(-0.128, 0, 0.054, this.tachNeedle, CockpitPart.tachNeedle, dialTexture(TACH_FACE), bezels));
    pod.add(this.buildGauge(0.128, 0, 0.054, this.speedNeedle, CockpitPart.speedNeedle, dialTexture(SPEEDO_FACE), bezels));

    // Small dials: fuel (set by `setFuel`) and engine temperature (normal).
    pod.add(
      this.buildGauge(-0.207, -0.012, 0.02, this.fuelNeedle, CockpitPart.fuelNeedle, smallDialTexture("E", "F", "FUEL"), bezels),
    );
    const temp = new THREE.Group();
    temp.rotation.z = needleAngle(0.45);
    pod.add(this.buildGauge(0.207, -0.012, 0.02, temp, CockpitPart.tempNeedle, smallDialTexture("C", "H", "TEMP"), bezels));

    // Digital display: gear, km/h and the warning lights, in a thin satin frame.
    const displayMaterial = backlit(COLORS.display, this.display.texture);
    this.dials.push(displayMaterial);
    const display = new THREE.Mesh(new THREE.PlaneGeometry(0.135, 0.0886), displayMaterial);
    display.name = CockpitPart.gearDisplay;
    display.position.set(0, 0, 0.002);
    pod.add(display);
    const frame = this.interior(COLORS.satin, 0.25);
    for (const y of [-0.0468, 0.0468]) bezels.add(new THREE.BoxGeometry(0.141, 0.005, 0.004), frame, 0, y, 0.003);
    bezels.flush(pod);

    // Glass over the whole cluster.
    const glass = this.glassPane(CLUSTER.width - 0.004, CLUSTER.height - 0.004);
    glass.name = CockpitPart.clusterGlass;
    glass.position.z = 0.016;
    pod.add(glass);

    this.group.add(pod);
  }

  /**
   * A clear glass pane with a faint sheen. It is not hit by rays: tests (and the driver)
   * look through it at the gauges.
   */
  private glassPane(width: number, height: number): THREE.Mesh {
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ map: cabinTexture("sheen"), transparent: true, depthWrite: false }),
    );
    glass.raycast = () => undefined;
    glass.renderOrder = 1;
    return glass;
  }

  /**
   * One round gauge: a face (with numbers when a picture is given), a chrome bezel and a
   * tapered needle with a dark centre cap. Faces and needles use unlit (basic) materials so
   * they look backlit; the bezel is added to `bezels` to be merged.
   */
  private buildGauge(
    x: number,
    y: number,
    radius: number,
    needlePivot: THREE.Group,
    needleName: string,
    face: THREE.Texture | null,
    bezels: MergedParts,
  ): THREE.Group {
    const gauge = new THREE.Group();
    gauge.position.set(x, y, 0.001);

    const faceMaterial = backlit(COLORS.gaugeFace, face);
    if (face) this.dials.push(faceMaterial);
    const dial = new THREE.Mesh(new THREE.CircleGeometry(radius, radius > 0.03 ? 36 : 20), faceMaterial);
    gauge.add(dial);
    // Chrome bezel: a rounded lip round the face, and a dark recess between them.
    bezels.add(new THREE.TorusGeometry(radius * 1.04, Math.max(radius * 0.05, 0.0018), 4, radius > 0.03 ? 36 : 20), this.metal(COLORS.chrome, 0.5, 90), x, y, 0.003);
    bezels.add(new THREE.RingGeometry(radius, radius * 1.04, radius > 0.03 ? 36 : 20), this.interior(COLORS.satin, 0.1), x, y, 0.0015);

    // Tapered needle with a short tail behind the pivot, drawn from the pivot upwards.
    const shape = new THREE.Shape();
    shape.moveTo(-radius * 0.05, -radius * 0.18);
    shape.lineTo(radius * 0.05, -radius * 0.18);
    shape.lineTo(radius * 0.016, radius * 0.86);
    shape.lineTo(-radius * 0.016, radius * 0.86);
    shape.closePath();
    const needle = new THREE.Mesh(new THREE.ShapeGeometry(shape), backlit(COLORS.needle));
    needlePivot.name = needleName;
    needlePivot.position.z = 0.004;
    needlePivot.add(needle);
    const cap = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.15, 16), backlit(COLORS.needleCap));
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
    const housing = this.interior(COLORS.mirrorHousing, 0.22);
    // Right door mirror, on the driver's side. Raised to clear the taller dashboard.
    this.addMirror(CockpitPart.mirrorRight, MIRROR_SPANS.right, texture, housing, {
      position: new THREE.Vector3(1.0, 1.0, -1.02),
      yaw: -0.6,
      pitch: 0,
      glass: [0.2, 0.13],
    });
    // Left door mirror, on the passenger side.
    this.addMirror(CockpitPart.mirrorLeft, MIRROR_SPANS.left, texture, housing, {
      position: new THREE.Vector3(-1.0, 1.0, -1.02),
      yaw: 0.95,
      pitch: 0,
      glass: [0.2, 0.13],
    });
    // Arms from the doors to the mirrors, under the glass so they do not cover the image.
    for (const x of [-0.92, 0.92]) {
      this.trim.add(roundedBox(0.1, 0.025, 0.04, 0.011), housing, x, 0.915, -1.07);
    }

    // Rear-view mirror at the top centre of the windscreen, turned towards the driver.
    this.addMirror(CockpitPart.mirrorRear, MIRROR_SPANS.rear, texture, housing, {
      // Placed so the whole mirror is on screen at 16:9 and it stays out of the clear view band.
      position: new THREE.Vector3(0.04, 1.33, -0.88),
      yaw: 0.56,
      pitch: 0.28,
      glass: [0.27, 0.075],
    });
    // Stem from the mirror up to the roof.
    this.trim.add(new THREE.CylinderGeometry(0.011, 0.014, 0.06, 8), housing, 0.04, 1.405, -0.88);
  }

  private addMirror(
    name: string,
    span: MirrorSpan,
    texture: THREE.Texture | null,
    housingMaterial: THREE.Material,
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

    const housing = new THREE.Mesh(roundedBox(width + 0.03, height + 0.025, 0.05, 0.022, 2), housingMaterial);
    housing.position.z = -0.027;
    mount.add(glass, housing);
    this.group.add(mount);
  }

  // ---------------------------------------------------------------- helpers

  /** Shared lit cabin material (see `makeInterior`). */
  private interior(color: number, glow = 0.35, kind: CabinKind | null = null): THREE.MeshLambertMaterial {
    const key = `i|${color}|${glow}|${kind}`;
    const found = this.materials.get(key);
    if (found instanceof THREE.MeshLambertMaterial) return found;
    const made = makeInterior(color, glow, kind);
    this.materials.set(key, made);
    return made;
  }

  /** Shared shiny metal material (see `makeMetal`). */
  private metal(color: number, glow = 0.4, shininess = 70, kind: CabinKind | null = null): THREE.MeshPhongMaterial {
    const key = `m|${color}|${glow}|${shininess}|${kind}`;
    const found = this.materials.get(key);
    if (found instanceof THREE.MeshPhongMaterial) return found;
    const made = makeMetal(color, glow, shininess, kind);
    this.materials.set(key, made);
    return made;
  }

  private addMesh(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
    if (projected.has(material)) boxUV(geometry);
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
    const geometry = new THREE.CapsuleGeometry(radius, length, 3, 10);
    if (projected.has(material)) boxUV(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(start).add(end).multiplyScalar(0.5);
    // The capsule's long axis is Y; turn it to point from start to end.
    const direction = end.clone().sub(start).normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
    this.group.add(mesh);
    return mesh;
  }
}
