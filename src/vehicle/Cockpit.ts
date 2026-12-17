import * as THREE from "three";
import { GameConfig } from "../core/GameConfig";
import { clamp, needleAngle, tachFraction } from "./CockpitMotion";
import { applyMirrorSpan, MIRROR_SPANS, type MirrorSpan } from "./Mirrors";

/**
 * The cockpit layer. Only the driver's camera sees it; the mirror camera does not.
 * This stops the mirrors from rendering themselves and keeps the cabin out of the mirror view.
 */
export const COCKPIT_LAYER = 1;

/** Names of cockpit parts, so tests and other code can find them. */
export const CockpitPart = {
  dashboard: "dashboard",
  bonnet: "bonnet",
  bonnetBulge: "bonnet-bulge",
  steeringWheel: "steering-wheel",
  wheelHub: "wheel-hub",
  binnacle: "binnacle",
  speedNeedle: "speed-needle",
  tachNeedle: "tach-needle",
  centreScreen: "centre-screen",
  pillarLeft: "pillar-left",
  pillarRight: "pillar-right",
  mirrorLeft: "mirror-left",
  mirrorRight: "mirror-right",
  mirrorRear: "mirror-rear",
} as const;

const COLORS = {
  dash: 0x34383e,
  dashPad: 0x40454c,
  dashTrim: 0x8d949c,
  vent: 0x16181b,
  pillar: 0x50565e,
  headliner: 0x9a9da1,
  door: 0x464c54,
  doorCap: 0x5f666f,
  body: 0xa1342a,
  bodyDark: 0x8e2c23,
  cowl: 0x1d2024,
  wheel: 0x1b1d20,
  wheelMarker: 0xb08a3e,
  gaugeFace: 0x0c0f12,
  gaugeRing: 0xaab3bb,
  gaugeTick: 0xe8ecf0,
  gaugeRed: 0xe0412b,
  needle: 0xff6a2a,
  screenFrame: 0x15171a,
  screen: 0x13283a,
  screenRoad: 0x5d6b78,
  screenCar: 0x4fc3f7,
  mirrorHousing: 0x24272b,
  mirrorTint: 0xe4eaef,
  mirrorBlank: 0x56606a,
} as const;

/**
 * Lit material for cabin parts. A little self-light stands in for light bouncing round the
 * cabin, so the interior reads as grey plastic instead of black shapes.
 */
function interior(color: number, glow = 0.35): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: glow });
}

/**
 * Low-poly interior and bonnet seen from the driver's seat. Right-hand drive: the driver,
 * the steering wheel and the gauges are on the right (x = GameConfig.cockpit.eyeSide), and
 * the car keeps to the left of the road.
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

  /**
   * @param mirrorTexture The rear camera image from `RearViewMirrors`. Without it the
   *   mirror glass is plain grey (used in tests).
   */
  constructor(mirrorTexture: THREE.Texture | null = null) {
    const side = GameConfig.cockpit.eyeSide;

    this.buildBody();
    this.buildCabin();
    this.buildSteeringWheel(side);
    this.buildBinnacle(side);
    this.buildCentreScreen();
    this.buildMirrors(mirrorTexture);

    this.speedNeedle.rotation.z = needleAngle(0);
    this.tachNeedle.rotation.z = needleAngle(tachFraction(0, 1, 0));

    this.group.traverse((object) => object.layers.set(COCKPIT_LAYER));
  }

  /**
   * Turn the wheel to match steering. A right turn (steer > 0) turns the wheel clockwise
   * as seen by the driver, which is a negative rotation about Z.
   */
  setSteer(steer: number): void {
    this.wheelPivot.rotation.z = -clamp(steer, -1, 1) * GameConfig.cockpit.wheelMaxRotation;
  }

  /** Move the gauge needles: speedometer from speed (m/s), rev counter from speed and throttle. */
  setInstruments(speed: number, throttle: number): void {
    const max = GameConfig.vehicle.maxForwardSpeed;
    this.speedNeedle.rotation.z = needleAngle(Math.abs(speed) / max);
    this.tachNeedle.rotation.z = needleAngle(tachFraction(speed, max, throttle));
  }

  // ---------------------------------------------------------------- body

  /** Bonnet with a centre bulge, front wings, and the dark strip at the windscreen base. */
  private buildBody(): void {
    const body = new THREE.MeshLambertMaterial({ color: COLORS.body });
    // Bonnet (hood): top at 0.80 m, from 1.25 m to 2.45 m ahead. Shows where the car's front is.
    this.addMesh(new THREE.BoxGeometry(1.7, 0.08, 1.2), body, 0, 0.76, -1.85).name = CockpitPart.bonnet;
    // Raised centre bulge, a shade darker, so the bonnet reads as a shape, not a flat slab.
    this.addMesh(
      new THREE.BoxGeometry(0.9, 0.025, 0.9),
      new THREE.MeshLambertMaterial({ color: COLORS.bodyDark }),
      0,
      0.81,
      -1.9,
    ).name = CockpitPart.bonnetBulge;
    // Front wings along each side. Kept low (top 0.81 m) so the clear view band stays open.
    for (const x of [-0.79, 0.79]) {
      this.addMesh(new THREE.BoxGeometry(0.12, 0.03, 1.1), body, x, 0.795, -1.85);
    }
    // Windscreen base (cowl) and wipers.
    const cowl = new THREE.MeshLambertMaterial({ color: COLORS.cowl });
    this.addMesh(new THREE.BoxGeometry(1.72, 0.03, 0.08), cowl, 0, 0.835, -1.28);
    this.addMesh(new THREE.BoxGeometry(0.55, 0.012, 0.02), cowl, 0.32, 0.856, -1.27).rotation.z = -0.06;
    this.addMesh(new THREE.BoxGeometry(0.55, 0.012, 0.02), cowl, -0.3, 0.856, -1.27).rotation.z = -0.06;
  }

  // ---------------------------------------------------------------- cabin

  /** Dashboard, windscreen pillars, roof line and doors. */
  private buildCabin(): void {
    // Dashboard: top at 0.82 m, from 0.82 m to 1.22 m ahead of the car's centre.
    this.addMesh(new THREE.BoxGeometry(1.72, 0.3, 0.4), interior(COLORS.dash), 0, 0.67, -1.02).name =
      CockpitPart.dashboard;
    // Soft top pad, sloping down towards the windscreen like a real dashboard.
    const pad = this.addMesh(new THREE.BoxGeometry(1.72, 0.035, 0.44), interior(COLORS.dashPad), 0, 0.84, -1.03);
    pad.rotation.x = -0.08;
    // Bright trim strip and two air vents on the dashboard face.
    this.addMesh(new THREE.BoxGeometry(1.5, 0.012, 0.01), interior(COLORS.dashTrim, 0.5), 0, 0.745, -0.817);
    for (const x of [-0.16, 0.12]) {
      this.addMesh(new THREE.BoxGeometry(0.13, 0.05, 0.012), interior(COLORS.vent, 0), x, 0.785, -0.816);
    }

    // Windscreen pillars (A-pillars): from the dashboard's outer corners up and back to the roof.
    // Seen from the driver's seat, the near (right) pillar is about 35 degrees right.
    const pillar = interior(COLORS.pillar);
    this.addBeam(new THREE.Vector3(-0.92, 0.86, -1.22), new THREE.Vector3(-0.8, 1.43, -0.84), 0.06, pillar).name =
      CockpitPart.pillarLeft;
    this.addBeam(new THREE.Vector3(0.92, 0.86, -1.22), new THREE.Vector3(0.8, 1.43, -0.84), 0.06, pillar).name =
      CockpitPart.pillarRight;

    // Roof: a light headliner with a slim header along the top of the windscreen.
    const headliner = interior(COLORS.headliner, 0.4);
    this.addMesh(new THREE.BoxGeometry(1.62, 0.04, 0.08), headliner, 0, 1.45, -0.86);
    this.addMesh(new THREE.BoxGeometry(1.62, 0.03, 1.4), headliner, 0, 1.475, -0.12);

    // Doors: inner panels with a lighter window sill and an armrest.
    const door = interior(COLORS.door);
    const cap = interior(COLORS.doorCap);
    for (const x of [-1, 1]) {
      this.addMesh(new THREE.BoxGeometry(0.05, 0.42, 1.5), door, x * 0.87, 0.72, -0.15);
      this.addMesh(new THREE.BoxGeometry(0.09, 0.025, 1.5), cap, x * 0.86, 0.94, -0.15);
      this.addMesh(new THREE.BoxGeometry(0.08, 0.05, 0.35), cap, x * 0.82, 0.78, -0.1);
    }
  }

  // ---------------------------------------------------------------- driver controls

  /**
   * Steering wheel in front of the driver's seat, tilted back towards the dashboard.
   * The upper half, with the hub and spokes, is in view; the gauges are seen through its
   * upper opening. The tilt is on an outer group, so steering only spins the inner pivot.
   */
  private buildSteeringWheel(side: number): void {
    const mount = new THREE.Group();
    mount.position.set(side, 0.87, -0.74);
    mount.rotation.x = -0.45;

    const material = interior(COLORS.wheel, 0.25);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.024, 8, 32), material);
    rim.name = CockpitPart.steeringWheel;
    // Small marker at the top of the rim, so the wheel's turning is easy to see.
    const marker = new THREE.Mesh(
      new THREE.BoxGeometry(0.018, 0.03, 0.052),
      new THREE.MeshLambertMaterial({ color: COLORS.wheelMarker }),
    );
    marker.position.set(0, 0.18, 0);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.065, 0.05, 12), material);
    hub.name = CockpitPart.wheelHub;
    hub.rotation.x = Math.PI / 2;
    const spokeAcross = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.04, 0.025), material);
    spokeAcross.position.y = -0.01;
    const spokeDown = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.025), material);
    spokeDown.position.y = -0.1;
    this.wheelPivot.add(rim, marker, hub, spokeAcross, spokeDown);
    mount.add(this.wheelPivot);

    // Steering column, from the hub into the dashboard.
    const column = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.3, 8), material);
    column.rotation.x = Math.PI / 2;
    column.position.z = -0.17;
    mount.add(column);

    this.group.add(mount);
  }

  /**
   * Gauge pod on the dashboard behind the wheel, seen through the wheel's upper opening:
   * speedometer on the left, rev counter on the right, under a small visor.
   */
  private buildBinnacle(side: number): void {
    const pod = new THREE.Group();
    pod.name = CockpitPart.binnacle;
    pod.position.set(side, 0.898, -0.93);
    // Tilt the face up towards the driver's eyes.
    pod.rotation.x = -0.3;

    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.11, 0.03), interior(COLORS.cowl, 0.2));
    panel.position.z = -0.016;
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.33, 0.016, 0.08), interior(COLORS.dash));
    visor.position.set(0, 0.063, 0.03);
    pod.add(panel, visor);

    // Speedometer: all ticks white (9 = none red). Rev counter: last two ticks red.
    pod.add(this.buildGauge(-0.068, this.speedNeedle, CockpitPart.speedNeedle, 9));
    pod.add(this.buildGauge(0.068, this.tachNeedle, CockpitPart.tachNeedle, 7));

    this.group.add(pod);
  }

  /**
   * One round gauge: dark face, light outer ring, nine ticks and a needle.
   * Gauges use unlit (basic) materials so they look backlit. Ticks from `redFrom` on are red.
   */
  private buildGauge(x: number, needlePivot: THREE.Group, needleName: string, redFrom: number): THREE.Group {
    const radius = 0.04;
    const gauge = new THREE.Group();
    gauge.position.set(x, 0, 0.001);

    const face = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 24),
      new THREE.MeshBasicMaterial({ color: COLORS.gaugeFace }),
    );
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.9, radius, 24),
      new THREE.MeshBasicMaterial({ color: COLORS.gaugeRing }),
    );
    ring.position.z = 0.001;
    gauge.add(face, ring);

    const tickGeometry = new THREE.BoxGeometry(0.0035, 0.009, 0.002);
    const white = new THREE.MeshBasicMaterial({ color: COLORS.gaugeTick });
    const red = new THREE.MeshBasicMaterial({ color: COLORS.gaugeRed });
    for (let i = 0; i <= 8; i += 1) {
      const angle = needleAngle(i / 8);
      const tick = new THREE.Mesh(tickGeometry, i >= redFrom ? red : white);
      tick.position.set(-Math.sin(angle) * radius * 0.76, Math.cos(angle) * radius * 0.76, 0.002);
      tick.rotation.z = angle;
      gauge.add(tick);
    }

    const needle = new THREE.Mesh(
      new THREE.BoxGeometry(0.0035, radius * 0.8, 0.002),
      new THREE.MeshBasicMaterial({ color: COLORS.needle }),
    );
    // The needle's base sits on the pivot, so rotating the pivot swings it round the centre.
    needle.position.y = radius * 0.35;
    needlePivot.name = needleName;
    needlePivot.position.z = 0.004;
    needlePivot.add(needle);
    const cap = new THREE.Mesh(
      new THREE.CircleGeometry(0.006, 12),
      new THREE.MeshBasicMaterial({ color: COLORS.cowl }),
    );
    cap.position.z = 0.006;
    gauge.add(needlePivot, cap);
    return gauge;
  }

  /** Centre screen on top of the dashboard, angled towards the driver, showing a simple map. */
  private buildCentreScreen(): void {
    const screen = new THREE.Group();
    screen.name = CockpitPart.centreScreen;
    screen.position.set(-0.06, 0.93, -0.94);
    screen.rotation.order = "YXZ";
    screen.rotation.set(-0.25, 0.3, 0);

    const basic = (color: number): THREE.MeshBasicMaterial => new THREE.MeshBasicMaterial({ color });
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.15, 0.02), interior(COLORS.screenFrame, 0.1));
    const display = new THREE.Mesh(new THREE.PlaneGeometry(0.226, 0.126), basic(COLORS.screen));
    display.position.z = 0.011;
    // Map: a road running up the screen with a side road, and the car as an arrow.
    const road = new THREE.Mesh(new THREE.PlaneGeometry(0.018, 0.126), basic(COLORS.screenRoad));
    road.position.set(0.01, 0, 0.012);
    const sideRoad = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.012), basic(COLORS.screenRoad));
    sideRoad.position.set(0.06, 0.025, 0.012);
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 0.014);
    arrowShape.lineTo(0.009, -0.01);
    arrowShape.lineTo(0, -0.005);
    arrowShape.lineTo(-0.009, -0.01);
    arrowShape.closePath();
    const arrow = new THREE.Mesh(new THREE.ShapeGeometry(arrowShape), basic(COLORS.screenCar));
    arrow.position.set(0.01, -0.03, 0.013);
    screen.add(frame, display, road, sideRoad, arrow);
    this.group.add(screen);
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
    // Right door mirror, on the driver's side.
    this.addMirror(CockpitPart.mirrorRight, MIRROR_SPANS.right, texture, {
      position: new THREE.Vector3(1.0, 0.97, -1.02),
      yaw: -0.6,
      pitch: 0,
      glass: [0.2, 0.13],
    });
    // Left door mirror, on the passenger side.
    this.addMirror(CockpitPart.mirrorLeft, MIRROR_SPANS.left, texture, {
      position: new THREE.Vector3(-1.0, 0.97, -1.02),
      yaw: 0.95,
      pitch: 0,
      glass: [0.2, 0.13],
    });
    // Arms from the doors to the mirrors, under the glass so they do not cover the image.
    const housing = interior(COLORS.mirrorHousing, 0.2);
    for (const x of [-0.9, 0.9]) {
      this.addMesh(new THREE.BoxGeometry(0.1, 0.025, 0.04), housing, x, 0.885, -1.07);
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
    this.addMesh(new THREE.BoxGeometry(0.025, 0.06, 0.025), housing, 0.04, 1.405, -0.88);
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
      new THREE.BoxGeometry(width + 0.03, height + 0.025, 0.05),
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

  /** A square beam of the given thickness from `start` to `end` (used for the windscreen pillars). */
  private addBeam(start: THREE.Vector3, end: THREE.Vector3, thickness: number, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(thickness, start.distanceTo(end), thickness), material);
    mesh.position.copy(start).add(end).multiplyScalar(0.5);
    // The box's long axis is Y; turn it to point from start to end.
    const direction = end.clone().sub(start).normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
    this.group.add(mesh);
    return mesh;
  }
}
