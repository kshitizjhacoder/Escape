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
  steeringWheel: "steering-wheel",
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
  dash: 0x262b31,
  dashPad: 0x353b43,
  trim: 0x1f2328,
  door: 0x3a4048,
  doorCap: 0x4a515a,
  headliner: 0x5b6067,
  body: 0xa1342a,
  wheel: 0x15171a,
  wheelMarker: 0xd9a441,
  gaugeFace: 0x0c0f12,
  gaugeRing: 0x9aa4ad,
  gaugeTick: 0xe8ecf0,
  gaugeRed: 0xe0412b,
  needle: 0xff6a2a,
  screenFrame: 0x111316,
  screen: 0x214a63,
  screenAccent: 0x4fa3c7,
  mirrorHousing: 0x1c1f23,
  mirrorTint: 0xdfe6ec,
  mirrorBlank: 0x56606a,
} as const;

/**
 * Low-poly interior and bonnet seen from the driver's seat. Left-hand drive: the driver,
 * the steering wheel and the gauges are on the left (x = GameConfig.cockpit.eyeSide).
 * Coordinates are local to the car: the driver looks towards -Z, x is to the right,
 * and y = 0 is the road.
 *
 * Layout rule: nothing may block the road ahead between 10 degrees above the horizon and
 * 8 degrees below it, across ±30 degrees left and right of the driver's eyes.
 * `tests/unit/CockpitView.test.ts` checks this, and checks that the mirrors can be seen.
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

  /** Bonnet, front wings and the dark strip at the bottom of the windscreen. */
  private buildBody(): void {
    // Bonnet (hood): top at 0.80 m, from 1.25 m to 2.45 m ahead. Shows where the car's front is.
    this.addBox(1.7, 0.08, 1.2, COLORS.body, 0, 0.76, -1.85).name = CockpitPart.bonnet;
    // Raised front wings along each side of the bonnet, so the car's width is easy to judge.
    // Kept low (top 0.81 m) so the far right corner of the clear view band stays open.
    this.addBox(0.12, 0.03, 1.1, COLORS.body, -0.79, 0.795, -1.85);
    this.addBox(0.12, 0.03, 1.1, COLORS.body, 0.79, 0.795, -1.85);
    // Windscreen base (cowl) and wipers.
    this.addBox(1.72, 0.03, 0.08, COLORS.trim, 0, 0.835, -1.28);
    this.addBox(0.55, 0.012, 0.02, COLORS.trim, -0.32, 0.856, -1.27).rotation.z = 0.06;
    this.addBox(0.55, 0.012, 0.02, COLORS.trim, 0.3, 0.856, -1.27).rotation.z = 0.06;
  }

  // ---------------------------------------------------------------- cabin

  /** Dashboard, windscreen pillars, roof line and doors. */
  private buildCabin(): void {
    // Dashboard: top at 0.82 m, from 0.82 m to 1.22 m ahead of the car's centre.
    this.addBox(1.72, 0.3, 0.4, COLORS.dash, 0, 0.67, -1.02).name = CockpitPart.dashboard;
    // Soft top pad, a little lighter, so the dashboard's edge stands out against the road.
    this.addBox(1.72, 0.03, 0.42, COLORS.dashPad, 0, 0.835, -1.03);

    // Windscreen pillars (A-pillars): from the dashboard's outer corners up and back to the
    // roof. Seen from the driver's seat, the left pillar is about 35 degrees left.
    this.addBeam(
      new THREE.Vector3(-0.92, 0.86, -1.22),
      new THREE.Vector3(-0.8, 1.43, -0.84),
      0.07,
      COLORS.trim,
    ).name = CockpitPart.pillarLeft;
    this.addBeam(
      new THREE.Vector3(0.92, 0.86, -1.22),
      new THREE.Vector3(0.8, 1.43, -0.84),
      0.07,
      COLORS.trim,
    ).name = CockpitPart.pillarRight;

    // Roof: the windscreen header seen at the top of the view, and the headliner behind it.
    this.addBox(1.62, 0.06, 0.1, COLORS.trim, 0, 1.46, -0.86);
    this.addBox(1.62, 0.03, 1.4, COLORS.headliner, 0, 1.475, -0.12);

    // Doors: inner panels with a lighter window sill, top at about 0.95 m.
    for (const x of [-1, 1]) {
      this.addBox(0.05, 0.42, 1.5, COLORS.door, x * 0.87, 0.72, -0.15);
      this.addBox(0.09, 0.025, 1.5, COLORS.doorCap, x * 0.86, 0.94, -0.15);
      // Armrest.
      this.addBox(0.08, 0.05, 0.35, COLORS.doorCap, x * 0.82, 0.78, -0.1);
    }
  }

  // ---------------------------------------------------------------- driver controls

  /**
   * Steering wheel in front of the driver's seat, tilted back towards the dashboard.
   * The tilt is on an outer group, so steering only spins the inner pivot.
   * Only the top of the rim is in view; the gold marker at the top shows the wheel turning.
   */
  private buildSteeringWheel(side: number): void {
    const mount = new THREE.Group();
    mount.position.set(side, 0.74, -0.78);
    mount.rotation.x = -0.4;

    const material = new THREE.MeshLambertMaterial({ color: COLORS.wheel });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.022, 8, 28), material);
    rim.name = CockpitPart.steeringWheel;
    const marker = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.05, 0.05),
      new THREE.MeshLambertMaterial({ color: COLORS.wheelMarker }),
    );
    marker.position.set(0, 0.175, 0);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 12), material);
    hub.rotation.x = Math.PI / 2;
    const spokeAcross = new THREE.Mesh(new THREE.BoxGeometry(0.33, 0.035, 0.025), material);
    const spokeDown = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.16, 0.025), material);
    spokeDown.position.y = -0.09;
    this.wheelPivot.add(rim, marker, hub, spokeAcross, spokeDown);
    mount.add(this.wheelPivot);

    // Steering column, from the hub into the dashboard.
    const column = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.3, 8), material);
    column.rotation.x = Math.PI / 2;
    column.position.z = -0.16;
    mount.add(column);

    this.group.add(mount);
  }

  /**
   * Gauge pod on top of the dashboard in front of the driver, seen just above the wheel rim:
   * speedometer on the left, rev counter on the right, under a small visor.
   */
  private buildBinnacle(side: number): void {
    // Base that sits on the dashboard pad.
    this.addBox(0.34, 0.05, 0.1, COLORS.dash, side, 0.865, -0.95);

    const pod = new THREE.Group();
    pod.name = CockpitPart.binnacle;
    pod.position.set(side, 0.935, -0.92);
    // Tilt the face up towards the driver's eyes.
    pod.rotation.x = -0.3;

    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(0.34, 0.13, 0.03),
      new THREE.MeshLambertMaterial({ color: COLORS.trim }),
    );
    panel.position.z = -0.016;
    const visor = new THREE.Mesh(
      new THREE.BoxGeometry(0.37, 0.018, 0.09),
      new THREE.MeshLambertMaterial({ color: COLORS.dash }),
    );
    visor.position.set(0, 0.075, 0.035);
    pod.add(panel, visor);

    // Speedometer: all ticks white (9 = none red). Rev counter: last two ticks red.
    pod.add(this.buildGauge(-0.08, this.speedNeedle, CockpitPart.speedNeedle, 9));
    pod.add(this.buildGauge(0.08, this.tachNeedle, CockpitPart.tachNeedle, 7));

    this.group.add(pod);
  }

  /**
   * One round gauge: dark face, light outer ring, nine ticks and a needle.
   * Gauges use unlit (basic) materials so they look backlit.
   * Ticks from `redFrom` onwards are red.
   */
  private buildGauge(x: number, needlePivot: THREE.Group, needleName: string, redFrom: number): THREE.Group {
    const gauge = new THREE.Group();
    gauge.position.set(x, 0, 0.001);

    const face = new THREE.Mesh(
      new THREE.CircleGeometry(0.05, 24),
      new THREE.MeshBasicMaterial({ color: COLORS.gaugeFace }),
    );
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.046, 0.051, 24),
      new THREE.MeshBasicMaterial({ color: COLORS.gaugeRing }),
    );
    ring.position.z = 0.001;
    gauge.add(face, ring);

    const tickGeometry = new THREE.BoxGeometry(0.004, 0.011, 0.002);
    const white = new THREE.MeshBasicMaterial({ color: COLORS.gaugeTick });
    const red = new THREE.MeshBasicMaterial({ color: COLORS.gaugeRed });
    for (let i = 0; i <= 8; i += 1) {
      const angle = needleAngle(i / 8);
      const tick = new THREE.Mesh(tickGeometry, i >= redFrom ? red : white);
      tick.position.set(-Math.sin(angle) * 0.038, Math.cos(angle) * 0.038, 0.002);
      tick.rotation.z = angle;
      gauge.add(tick);
    }

    const needle = new THREE.Mesh(
      new THREE.BoxGeometry(0.004, 0.04, 0.002),
      new THREE.MeshBasicMaterial({ color: COLORS.needle }),
    );
    // The needle's base sits on the pivot, so rotating the pivot swings the needle round the centre.
    needle.position.y = 0.017;
    needlePivot.name = needleName;
    needlePivot.position.z = 0.004;
    needlePivot.add(needle);
    const cap = new THREE.Mesh(
      new THREE.CircleGeometry(0.007, 12),
      new THREE.MeshBasicMaterial({ color: COLORS.trim }),
    );
    cap.position.z = 0.006;
    gauge.add(needlePivot, cap);
    return gauge;
  }

  /** Centre screen on top of the dashboard, angled towards the driver. */
  private buildCentreScreen(): void {
    const screen = new THREE.Group();
    screen.name = CockpitPart.centreScreen;
    screen.position.set(0.05, 0.92, -0.93);
    screen.rotation.order = "YXZ";
    screen.rotation.set(-0.25, -0.3, 0);

    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(0.25, 0.15, 0.02),
      new THREE.MeshLambertMaterial({ color: COLORS.screenFrame }),
    );
    const display = new THREE.Mesh(
      new THREE.PlaneGeometry(0.22, 0.12),
      new THREE.MeshBasicMaterial({ color: COLORS.screen }),
    );
    display.position.z = 0.011;
    // A simple map-like stripe, so the screen does not read as a black box.
    const route = new THREE.Mesh(
      new THREE.PlaneGeometry(0.02, 0.1),
      new THREE.MeshBasicMaterial({ color: COLORS.screenAccent }),
    );
    route.position.set(0.02, 0, 0.012);
    route.rotation.z = -0.4;
    screen.add(frame, display, route);
    this.group.add(screen);
  }

  // ---------------------------------------------------------------- mirrors

  /**
   * Left and right door mirrors outside the windscreen pillars, and the rear-view mirror
   * hanging from the roof. Each glass faces the driver's eyes and shows its slice of the
   * rear camera image. The right mirror is outside the default view (about 64 degrees
   * right); hold C and steer right to look at it, as in a real car.
   */
  private buildMirrors(texture: THREE.Texture | null): void {
    // Left door mirror, on the driver's side.
    this.addMirror(CockpitPart.mirrorLeft, MIRROR_SPANS.left, texture, {
      position: new THREE.Vector3(-1.0, 0.97, -1.02),
      yaw: 0.6,
      pitch: 0,
      glass: [0.2, 0.13],
    });
    // Arm from the door to the mirror, under the glass so it does not cover the image.
    this.addBox(0.1, 0.025, 0.04, COLORS.mirrorHousing, -0.9, 0.885, -1.07);

    // Right door mirror, on the passenger side.
    this.addMirror(CockpitPart.mirrorRight, MIRROR_SPANS.right, texture, {
      position: new THREE.Vector3(1.0, 0.97, -1.02),
      yaw: -0.95,
      pitch: 0,
      glass: [0.2, 0.13],
    });
    this.addBox(0.1, 0.025, 0.04, COLORS.mirrorHousing, 0.9, 0.885, -1.07);

    // Rear-view mirror at the top centre of the windscreen, turned towards the driver.
    this.addMirror(CockpitPart.mirrorRear, MIRROR_SPANS.rear, texture, {
      position: new THREE.Vector3(0, 1.33, -0.8),
      yaw: -0.65,
      pitch: 0.25,
      glass: [0.27, 0.075],
    });
    // Stem from the mirror up to the roof.
    this.addBox(0.025, 0.07, 0.025, COLORS.mirrorHousing, 0, 1.405, -0.83);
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
      new THREE.MeshLambertMaterial({ color: COLORS.mirrorHousing }),
    );
    housing.position.z = -0.027;
    mount.add(glass, housing);
    this.group.add(mount);
  }

  // ---------------------------------------------------------------- helpers

  private addBox(
    width: number,
    height: number,
    depth: number,
    color: number,
    x: number,
    y: number,
    z: number,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(width, height, depth),
      new THREE.MeshLambertMaterial({ color }),
    );
    mesh.position.set(x, y, z);
    this.group.add(mesh);
    return mesh;
  }

  /** A square beam of the given thickness from `start` to `end` (used for the windscreen pillars). */
  private addBeam(start: THREE.Vector3, end: THREE.Vector3, thickness: number, color: number): THREE.Mesh {
    const length = start.distanceTo(end);
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(thickness, length, thickness),
      new THREE.MeshLambertMaterial({ color }),
    );
    mesh.position.copy(start).add(end).multiplyScalar(0.5);
    // The box's long axis is Y; turn it to point from start to end.
    const direction = end.clone().sub(start).normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
    this.group.add(mesh);
    return mesh;
  }
}
