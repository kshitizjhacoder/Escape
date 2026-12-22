import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GameConfig } from "../core/GameConfig";

/**
 * The player's car seen from outside: an original low-poly late-1980s wedge coupé (no real
 * car's design, badge or name). Car-local frame as everywhere else: the nose points to -Z,
 * +X is the car's right, +Y is up, the origin is the body's centre on the road.
 *
 * Static parts are merged into one mesh per material (paint, trim, glass, chrome, plates).
 * The wheels, the pop-up headlamps and the lamp groups are their own meshes so they can move
 * or glow. Lamps change only their colour, so switching them never rebuilds a shader.
 */

/** What the model shows each frame. */
export interface CarModelInput {
  /** Forward speed in m/s (negative in reverse). */
  readonly speed: number;
  /** Steering input, -1 (left) to 1 (right). */
  readonly steer: number;
  readonly braking: boolean;
  readonly reversing: boolean;
  readonly headlights: boolean;
  readonly signalLeft: boolean;
  readonly signalRight: boolean;
}

const COLORS = {
  paint: 0xc8141c,
  trim: 0x141518,
  glass: 0x0a0d12,
  chrome: 0xd8dde2,
  rubber: 0x1a1a1c,
  brakeOff: 0x5a0d10,
  brakeTail: 0xb3141a,
  brakeOn: 0xff2a2a,
  reverseOff: 0x8c8c8c,
  reverseOn: 0xffffff,
  amberOff: 0x7a4a10,
  amberOn: 0xffa21a,
  lensOff: 0x9aa3ab,
  lensOn: 0xfffbe8,
} as const;

/** Tyre radius and width in metres. */
const TYRE_RADIUS = 0.31;
const TYRE_WIDTH = 0.22;

/** Bonnet slope: the bonnet line falls 0.086 m over 0.4 m towards the nose (profile points below). */
const BONNET_SLOPE = Math.atan2(0.758 - 0.672, 1.8 - 1.4);

/** Keep only position, normal and uv, without an index, so pieces merge cleanly. */
function clean(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (!g.hasAttribute("normal")) g.computeVertexNormals();
  if (!g.hasAttribute("uv")) {
    const count = g.getAttribute("position").count;
    g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const name of Object.keys(g.attributes)) {
    if (name !== "position" && name !== "normal" && name !== "uv") g.deleteAttribute(name);
  }
  g.clearGroups();
  return g;
}

function roundedBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const radius = Math.max(0.002, Math.min(r, Math.min(w, h, d) / 2 - 0.001));
  return new RoundedBoxGeometry(w, h, d, 1, radius);
}

function placed(geometry: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, "YXZ"));
  m.setPosition(x, y, z);
  geometry.applyMatrix4(m);
  return geometry;
}

const smoothstep = (t: number): number => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/**
 * Extrude a side profile across the car. `profile` is a list of (z, y) points (car-local, the
 * nose at -Z); the result spans x = -halfWidth..halfWidth with rounded (bevelled) edges.
 * `narrow(y, z)` returns a factor that pulls each vertex's x in (plan-view rounding and
 * tumblehome).
 */
function extrudeProfile(
  profile: readonly (readonly [number, number])[],
  halfWidth: number,
  bevel: { thickness: number; size: number; segments: number },
  narrow: (y: number, z: number) => number,
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  profile.forEach(([z, y], i) => (i === 0 ? shape.moveTo(z, y) : shape.lineTo(z, y)));
  shape.closePath();
  const depth = 2 * (halfWidth - bevel.thickness);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel.thickness,
    bevelSize: bevel.size,
    bevelSegments: bevel.segments,
    curveSegments: 4,
  });
  // Shape x becomes car z, the extrusion axis becomes car x (a proper rotation, so faces stay outward).
  geometry.rotateY(-Math.PI / 2);
  geometry.translate(depth / 2, 0, 0);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i += 1) {
    position.setX(i, position.getX(i) * narrow(position.getY(i), position.getZ(i)));
  }
  geometry.deleteAttribute("normal");
  return toCreasedNormals(geometry, Math.PI / 4);
}

/** Points of a wheel arch, over the top of a circle, from its front foot to its rear foot. */
function arch(zAxle: number, yAxle: number, radius: number, yBottom: number, segments = 12): [number, number][] {
  const alpha = Math.asin(Math.min(1, (yAxle - yBottom) / radius));
  const points: [number, number][] = [];
  for (let i = 0; i <= segments; i += 1) {
    const theta = Math.PI + alpha - (i / segments) * (Math.PI + 2 * alpha);
    points.push([zAxle + radius * Math.cos(theta), yAxle + radius * Math.sin(theta)]);
  }
  return points;
}

function canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  draw(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** An 80s "turbine" alloy: silver dish, ten dark slots, a dark centre cap. */
function rimTexture(): THREE.Texture | null {
  return canvasTexture(128, 128, (ctx) => {
    const c = 64;
    ctx.fillStyle = "#1a1a1c";
    ctx.fillRect(0, 0, 128, 128);
    const dish = ctx.createRadialGradient(c - 12, c - 14, 6, c, c, 62);
    dish.addColorStop(0, "#f2f4f6");
    dish.addColorStop(0.7, "#b9bec4");
    dish.addColorStop(1, "#80868d");
    ctx.fillStyle = dish;
    ctx.beginPath();
    ctx.arc(c, c, 62, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#2a2d31";
    for (let i = 0; i < 10; i += 1) {
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate((i / 10) * Math.PI * 2);
      ctx.beginPath();
      ctx.moveTo(22, -5);
      ctx.lineTo(52, -9);
      ctx.quadraticCurveTo(55, 0, 52, 7);
      ctx.lineTo(22, 3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.strokeStyle = "#e9ecef";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(c, c, 60, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#2b2e33";
    ctx.beginPath();
    ctx.arc(c, c, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#c7ccd2";
    ctx.beginPath();
    ctx.arc(c, c, 6, 0, Math.PI * 2);
    ctx.fill();
  });
}

/** Number plates: top half white (front), bottom half yellow (rear), both reading ESCAPE. */
function plateTexture(): THREE.Texture | null {
  return canvasTexture(256, 128, (ctx) => {
    for (const [y, bg] of [
      [0, "#f4f4ee"],
      [64, "#f5c518"],
    ] as const) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, y, 256, 64);
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 4;
      ctx.strokeRect(4, y + 4, 248, 56);
      ctx.fillStyle = "#111";
      ctx.font = "bold 44px Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("ESCAPE", 128, y + 34);
    }
  });
}

/** Soft dark ellipse under the car (cheap contact shadow). */
function shadowTexture(): THREE.Texture | null {
  return canvasTexture(128, 64, (ctx) => {
    ctx.save();
    ctx.scale(1, 0.5);
    const g = ctx.createRadialGradient(64, 64, 10, 64, 64, 64);
    g.addColorStop(0, "rgba(0,0,0,0.75)");
    g.addColorStop(0.6, "rgba(0,0,0,0.45)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    ctx.restore();
  });
}

interface Wheel {
  readonly steerPivot: THREE.Group;
  readonly spin: THREE.Mesh;
  readonly front: boolean;
}

export class CarModel {
  /** Root of the exterior; add it to the car's object. */
  readonly group = new THREE.Group();

  private readonly wheels: Wheel[] = [];
  private readonly popUps: THREE.Group[] = [];
  private readonly brake: THREE.MeshBasicMaterial;
  private readonly reverse: THREE.MeshBasicMaterial;
  private readonly indicatorLeft: THREE.MeshBasicMaterial;
  private readonly indicatorRight: THREE.MeshBasicMaterial;
  private readonly lens: THREE.MeshBasicMaterial;
  private spinAngle = 0;
  private steerAngle = 0;
  private popUp = 0;

  constructor() {
    this.group.name = "car-model";
    const paint = new THREE.MeshPhongMaterial({ color: COLORS.paint, specular: 0x666666, shininess: 70 });
    const trim = new THREE.MeshPhongMaterial({ color: COLORS.trim, specular: 0x222222, shininess: 20, side: THREE.DoubleSide });
    const glass = new THREE.MeshPhongMaterial({ color: COLORS.glass, specular: 0x9aaabb, shininess: 110 });
    const chrome = new THREE.MeshPhongMaterial({ color: COLORS.chrome, specular: 0xffffff, shininess: 120 });
    const plateMap = plateTexture();
    const plate = new THREE.MeshLambertMaterial(plateMap ? { map: plateMap } : { color: 0xf5c518 });
    this.brake = new THREE.MeshBasicMaterial({ color: COLORS.brakeOff });
    this.reverse = new THREE.MeshBasicMaterial({ color: COLORS.reverseOff });
    this.indicatorLeft = new THREE.MeshBasicMaterial({ color: COLORS.amberOff });
    this.indicatorRight = new THREE.MeshBasicMaterial({ color: COLORS.amberOff });
    this.lens = new THREE.MeshBasicMaterial({ color: COLORS.lensOff });

    const v = GameConfig.vehicle;
    const halfW = v.bodyWidth / 2;
    // Rear axle sits rearOverhang ahead of the tail (+Z is backwards); front axle one wheelbase ahead.
    const rearAxleZ = v.bodyLength / 2 - v.rearOverhang;
    const frontAxleZ = rearAxleZ - v.wheelbase;
    const track = v.bodyWidth - 0.35;

    const paintParts: THREE.BufferGeometry[] = [];
    const trimParts: THREE.BufferGeometry[] = [];
    const glassParts: THREE.BufferGeometry[] = [];
    const chromeParts: THREE.BufferGeometry[] = [];
    const plateParts: THREE.BufferGeometry[] = [];
    const brakeParts: THREE.BufferGeometry[] = [];
    const reverseParts: THREE.BufferGeometry[] = [];
    const leftParts: THREE.BufferGeometry[] = [];
    const rightParts: THREE.BufferGeometry[] = [];

    // ------------------------------------------------------------ lower body (wedge)
    // Profile in (z, y); the bevel adds about 4 cm all round.
    const yBottom = 0.24;
    const archR = 0.44;
    const body: [number, number][] = [
      [-1.86, yBottom],
      ...arch(frontAxleZ, TYRE_RADIUS, archR, yBottom),
      ...arch(rearAxleZ, TYRE_RADIUS, archR, yBottom),
      [1.92, 0.26],
      [1.96, 0.32],
      [1.97, 0.56],
      [1.95, 0.8],
      [1.8, 0.855],
      [1.4, 0.872],
      [0.4, 0.868],
      [-0.3, 0.852],
      [-0.8, 0.832],
      [-1.4, 0.758],
      [-1.8, 0.672],
      [-1.92, 0.615],
      [-1.97, 0.53],
      [-1.965, 0.4],
      [-1.91, 0.29],
    ];
    paintParts.push(
      extrudeProfile(body, halfW, { thickness: 0.07, size: 0.04, segments: 3 }, (y, z) => {
        let k = 1;
        k *= 1 - 0.1 * smoothstep((-1.45 - z) / 0.6) ** 1.5;
        k *= 1 - 0.05 * smoothstep((z - 1.55) / 0.45);
        k *= 1 - 0.05 * smoothstep((y - 0.62) / 0.28);
        k *= 1 - 0.03 * smoothstep((0.34 - y) / 0.14);
        return k;
      }),
    );

    // ------------------------------------------------------------ greenhouse (black glass) and roof
    const cabinHalf = 0.75;
    const cabinNarrow = (y: number, z: number): number =>
      (1 - 0.21 * smoothstep((y - 0.84) / 0.44)) * (1 - 0.05 * smoothstep((-0.35 - z) / 0.45));
    const cabin: [number, number][] = [
      [-0.8, 0.84],
      [-0.06, 1.235],
      [0.3, 1.262],
      [0.74, 1.25],
      [1.1, 1.09],
      [1.56, 0.895],
      [1.62, 0.84],
    ];
    glassParts.push(extrudeProfile(cabin, cabinHalf, { thickness: 0.06, size: 0.03, segments: 2 }, cabinNarrow));
    // Body-colour roof panel sitting on the black glass ("floating roof").
    const roof: [number, number][] = [
      [-0.12, 1.212],
      [-0.04, 1.262],
      [0.3, 1.292],
      [0.72, 1.279],
      [0.86, 1.215],
      [0.72, 1.232],
      [0.3, 1.245],
      [-0.04, 1.222],
    ];
    paintParts.push(extrudeProfile(roof, cabinHalf * 1.015, { thickness: 0.03, size: 0.015, segments: 2 }, cabinNarrow));
    // Slim body-colour B-pillar strips behind the doors.
    for (const s of [-1, 1]) {
      const y = 1.02;
      const x = s * (cabinHalf * cabinNarrow(y, 0.55) + 0.006);
      paintParts.push(placed(roundedBox(0.012, 0.36, 0.08, 0.005), x, y, 0.56, 0, 0, s * 0.18));
    }

    // ------------------------------------------------------------ black trim
    // Bumpers.
    trimParts.push(placed(roundedBox(1.68, 0.17, 0.2, 0.06), 0, 0.33, -1.94));
    trimParts.push(placed(roundedBox(1.76, 0.17, 0.2, 0.06), 0, 0.34, 1.93));
    // Front air intake slot.
    trimParts.push(placed(roundedBox(1.0, 0.05, 0.04, 0.02), 0, 0.47, -2.0));
    // Side skirts and rubbing strips between the wheel arches.
    const skirtLen = rearAxleZ - archR - (frontAxleZ + archR) + 0.06;
    const skirtZ = (rearAxleZ + frontAxleZ) / 2;
    for (const s of [-1, 1]) {
      trimParts.push(placed(roundedBox(0.06, 0.12, skirtLen, 0.025), s * 0.925, 0.27, skirtZ));
      trimParts.push(placed(roundedBox(0.03, 0.045, skirtLen, 0.012), s * 0.958, 0.53, skirtZ));
    }
    // Arch liners: black half-tubes over each axle, so the arches look dark inside instead of red.
    for (const z of [frontAxleZ, rearAxleZ]) {
      // Theta π..2π covers x ≤ 0 around the cylinder's Y axis; turning about Z by -π/2 moves the
      // axis to X and that half to y ≥ 0 (the top of the arch).
      const liner = new THREE.CylinderGeometry(archR - 0.03, archR - 0.03, v.bodyWidth - 0.06, 14, 1, true, Math.PI, Math.PI);
      liner.rotateZ(-Math.PI / 2);
      trimParts.push(placed(liner, 0, TYRE_RADIUS, z));
    }
    // Rear light panel across the tail.
    trimParts.push(placed(roundedBox(1.7, 0.16, 0.05, 0.02), 0, 0.69, 1.99));
    // Spoiler lip on the boot, on two small stands.
    trimParts.push(placed(roundedBox(1.56, 0.035, 0.22, 0.015), 0, 0.945, 1.84, -0.14));
    for (const s of [-1, 1]) trimParts.push(placed(roundedBox(0.05, 0.07, 0.07, 0.01), s * 0.62, 0.905, 1.86));
    // Door mirrors: black stalk, body-colour cap.
    for (const s of [-1, 1]) {
      trimParts.push(placed(roundedBox(0.1, 0.03, 0.05, 0.01), s * 0.9, 0.9, -0.56));
      paintParts.push(placed(roundedBox(0.1, 0.085, 0.15, 0.035), s * 0.98, 0.93, -0.56));
    }
    // Number plate holders.
    trimParts.push(placed(roundedBox(0.54, 0.14, 0.02, 0.01), 0, 0.535, 2.012));
    trimParts.push(placed(roundedBox(0.54, 0.14, 0.02, 0.01), 0, 0.34, -2.04));

    // ------------------------------------------------------------ plates, chrome, lamps
    const plateGeom = (vStart: number): THREE.BufferGeometry => {
      const g = new THREE.PlaneGeometry(0.5, 0.115);
      const uv = g.getAttribute("uv");
      for (let i = 0; i < uv.count; i += 1) uv.setY(i, vStart + uv.getY(i) * 0.5);
      return g;
    };
    // Rear plate (yellow, lower half of the texture) faces +Z; front plate (white) faces -Z.
    plateParts.push(placed(plateGeom(0), 0, 0.535, 2.024));
    plateParts.push(placed(plateGeom(0.5), 0, 0.34, -2.052, 0, Math.PI));

    const exhaust = new THREE.CylinderGeometry(0.045, 0.05, 0.18, 12);
    exhaust.rotateX(Math.PI / 2);
    chromeParts.push(placed(exhaust, -0.55, 0.25, 1.98));

    // Rear lamps (from the centre out): reverse, brake/tail, indicator. Front indicators in the bumper.
    for (const s of [-1, 1]) {
      reverseParts.push(placed(roundedBox(0.14, 0.1, 0.03, 0.01), s * 0.3, 0.69, 2.015));
      brakeParts.push(placed(roundedBox(0.32, 0.11, 0.03, 0.01), s * 0.56, 0.69, 2.015));
      const amberRear = placed(roundedBox(0.1, 0.11, 0.03, 0.01), s * 0.78, 0.69, 2.012);
      const amberFront = placed(roundedBox(0.2, 0.06, 0.03, 0.01), s * 0.66, 0.34, -2.045);
      const repeater = placed(roundedBox(0.02, 0.035, 0.09, 0.008), s * 0.958, 0.66, frontAxleZ - 0.5);
      (s < 0 ? leftParts : rightParts).push(amberRear, amberFront, repeater);
    }

    const mesh = (parts: THREE.BufferGeometry[], material: THREE.Material, name: string, shadow = true): THREE.Mesh => {
      const m = new THREE.Mesh(mergeGeometries(parts.map(clean)), material);
      m.name = name;
      m.castShadow = shadow;
      this.group.add(m);
      return m;
    };
    mesh(paintParts, paint, "car-paint");
    mesh(trimParts, trim, "car-trim");
    mesh(glassParts, glass, "car-glass");
    mesh(chromeParts, chrome, "car-chrome", false);
    mesh(plateParts, plate, "car-plates", false);
    mesh(brakeParts, this.brake, "car-brake-lamps", false);
    mesh(reverseParts, this.reverse, "car-reverse-lamps", false);
    mesh(leftParts, this.indicatorLeft, "car-indicators-left", false);
    mesh(rightParts, this.indicatorRight, "car-indicators-right", false);

    // ------------------------------------------------------------ pop-up headlamps
    // Each pod hinges at the rear edge of its lid. Closed, the lid lies flush with the sloping
    // bonnet; open, it turns up so the lens (the pod's underside) faces forward.
    const podW = 0.4;
    const podD = 0.25;
    const podH = 0.12;
    const podGeom = clean(placed(roundedBox(podW, podH, podD, 0.02), 0, -podH / 2, -podD / 2));
    const lensGeom = new THREE.PlaneGeometry(podW - 0.07, podD - 0.08);
    // Plane faces +Z; a quarter turn about X makes it face -Y (the pod's underside).
    lensGeom.rotateX(Math.PI / 2);
    lensGeom.translate(0, -podH - 0.002, -podD / 2);
    const shutLine = clean(roundedBox(podW + 0.03, 0.01, podD + 0.03, 0.004));
    const hingeZ = -1.43;
    // Bonnet top (profile line plus the 4 cm bevel) at the hinge, just above it.
    const hingeY = 0.758 + 0.04 - Math.tan(BONNET_SLOPE) * (-1.4 - hingeZ) + 0.006;
    for (const s of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.name = "car-popup";
      pivot.position.set(s * 0.56, hingeY, hingeZ);
      pivot.rotation.x = -BONNET_SLOPE;
      const pod = new THREE.Mesh(podGeom, paint);
      pod.castShadow = true;
      const lens = new THREE.Mesh(lensGeom, this.lens);
      pivot.add(pod, lens);
      this.group.add(pivot);
      // The dark gap round the closed lid.
      const gap = new THREE.Mesh(shutLine, trim);
      gap.position.set(
        s * 0.56,
        hingeY - 0.008 - Math.sin(BONNET_SLOPE) * (podD / 2),
        hingeZ - Math.cos(BONNET_SLOPE) * (podD / 2),
      );
      gap.rotation.x = -BONNET_SLOPE;
      this.group.add(gap);
      this.popUps.push(pivot);
    }

    // ------------------------------------------------------------ wheels
    const tyreProfile = [
      [0.2, -0.112],
      [0.265, -0.116],
      [0.298, -0.1],
      [TYRE_RADIUS, -0.068],
      [TYRE_RADIUS, 0.068],
      [0.298, 0.1],
      [0.265, 0.116],
      [0.2, 0.112],
    ].map(([r = 0, y = 0]) => new THREE.Vector2(r, y * (TYRE_WIDTH / 0.232)));
    const tyre = new THREE.LatheGeometry(tyreProfile, 20);
    // Circle faces +Z; turn it to face +Y (the lathe axis), then sit it in the tyre's outer side.
    const rimDisc = new THREE.CircleGeometry(0.235, 20);
    rimDisc.rotateX(-Math.PI / 2);
    rimDisc.translate(0, 0.085, 0);
    const innerDisc = new THREE.CircleGeometry(0.21, 12);
    innerDisc.rotateX(Math.PI / 2);
    innerDisc.translate(0, -0.09, 0);
    const wheelGeom = mergeGeometries([tyre, rimDisc, innerDisc], true);
    // Lathe axis Y → car X, with the rim (+Y) on the outside (+X).
    wheelGeom.rotateZ(-Math.PI / 2);
    const rimMap = rimTexture();
    const rubber = new THREE.MeshLambertMaterial({ color: COLORS.rubber });
    const rim = new THREE.MeshPhongMaterial(
      rimMap ? { map: rimMap, specular: 0x888888, shininess: 60 } : { color: COLORS.chrome },
    );
    for (const [front, z] of [
      [true, frontAxleZ],
      [false, rearAxleZ],
    ] as const) {
      for (const s of [-1, 1]) {
        const steerPivot = new THREE.Group();
        steerPivot.position.set((s * track) / 2, TYRE_RADIUS, z);
        const spin = new THREE.Mesh(wheelGeom, [rubber, rim, rubber]);
        spin.name = "car-wheel";
        spin.castShadow = true;
        // Left wheels are mirrored so their rims face out too.
        spin.scale.x = s;
        steerPivot.add(spin);
        this.group.add(steerPivot);
        this.wheels.push({ steerPivot, spin, front });
      }
    }

    // ------------------------------------------------------------ contact shadow
    const shadowMap = shadowTexture();
    if (shadowMap) {
      const blob = new THREE.Mesh(
        // Long side along Z (the car's length).
        new THREE.PlaneGeometry(v.bodyLength + 0.7, v.bodyWidth + 0.6).rotateX(-Math.PI / 2).rotateY(Math.PI / 2),
        new THREE.MeshBasicMaterial({
          map: shadowMap,
          transparent: true,
          opacity: 0.4,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        }),
      );
      blob.name = "car-shadow";
      blob.position.y = 0.05;
      blob.renderOrder = 1;
      this.group.add(blob);
    }
  }

  get visible(): boolean {
    return this.group.visible;
  }

  set visible(on: boolean) {
    this.group.visible = on;
  }

  /** Meshes and triangles in the model (for the report and the debug hook). */
  stats(): { meshes: number; triangles: number } {
    let meshes = 0;
    let triangles = 0;
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        meshes += 1;
        const g = o.geometry as THREE.BufferGeometry;
        triangles += (g.index ? g.index.count : g.getAttribute("position").count) / 3;
      }
    });
    return { meshes, triangles: Math.round(triangles) };
  }

  /** Spin and steer the wheels, raise the pop-ups, and light the lamps for one frame. */
  update(dt: number, input: CarModelInput): void {
    const step = Math.max(0, Math.min(dt, GameConfig.maxFrameTime));
    const v = GameConfig.vehicle;
    // Rolling forward (-Z) turns the wheel's top forward: a negative turn about X.
    this.spinAngle = (this.spinAngle - (input.speed / TYRE_RADIUS) * step) % (Math.PI * 2);
    const wanted = (input.steer * v.maxSteerAngle) / (1 + Math.abs(input.speed) * v.steerSpeedFalloff);
    this.steerAngle += (wanted - this.steerAngle) * (1 - Math.exp(-step * 12));
    for (const w of this.wheels) {
      w.spin.rotation.x = this.spinAngle;
      // Positive steer turns right (+X); a positive turn about Y would turn left.
      w.steerPivot.rotation.y = w.front ? -this.steerAngle : 0;
    }

    // Pop-up headlamps take about 0.6 s to rise or fold.
    const target = input.headlights ? 1 : 0;
    const rate = step / 0.6;
    this.popUp = target > this.popUp ? Math.min(target, this.popUp + rate) : Math.max(target, this.popUp - rate);
    const t = smoothstep(this.popUp);
    for (const pivot of this.popUps) pivot.rotation.x = -BONNET_SLOPE + t * (Math.PI / 2 + BONNET_SLOPE);

    this.lens.color.setHex(input.headlights ? COLORS.lensOn : COLORS.lensOff);
    this.brake.color.setHex(input.braking ? COLORS.brakeOn : input.headlights ? COLORS.brakeTail : COLORS.brakeOff);
    this.reverse.color.setHex(input.reversing ? COLORS.reverseOn : COLORS.reverseOff);
    this.indicatorLeft.color.setHex(input.signalLeft ? COLORS.amberOn : COLORS.amberOff);
    this.indicatorRight.color.setHex(input.signalRight ? COLORS.amberOn : COLORS.amberOff);
  }
}
