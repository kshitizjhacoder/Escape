import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GameConfig } from "../core/GameConfig";

/**
 * The player's car seen from outside: a generic classic rear-engined sports coupé in glossy red
 * (long low bonnet between raised front wings, round upright headlamps, a fastback roof flowing
 * into a short rounded tail over wide rear haunches). No real make's name, crest or badge; the
 * plates read ESCAPE. Car-local frame as everywhere else: the nose points to -Z, +X is the car's
 * right, +Y is up, the origin is the body's centre on the road.
 *
 * The body is two lofts over analytic cross-sections (rounded superellipse sections sampled
 * along Z): the lower body (with the wheel wells cut in) and the cabin/fastback. Windows, frames,
 * the engine-lid grille and the chrome belt line are patches of the cabin surface, lifted a few
 * millimetres. Lamps and bumpers at the nose and tail are ribbons that follow the body surface.
 *
 * Static parts are merged into one mesh per material (paint, trim, glass, chrome, plates). The
 * wheels and the lamp groups are their own meshes so they can move or glow. Lamps change only
 * their colour, so switching them never rebuilds a shader.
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
  paint: 0xc8101a,
  trim: 0x111214,
  glass: 0x0b0f15,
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

/** Round headlamps: centre (x is ±), lens radius. The lens z comes from the body surface. */
const LAMP_X = 0.6;
const LAMP_Y = 0.655;
const LAMP_R = 0.085;

type Pt = readonly [number, number];
type V3 = [number, number, number];

/**
 * A smooth curve through (z, value) points: monotone cubic Hermite (no overshoot between
 * points), held flat outside the first and last point.
 */
function spline(points: readonly Pt[]): (z: number) => number {
  const n = points.length;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i += 1) d.push((ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!));
  const m: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (i === 0) m.push(d[0]!);
    else if (i === n - 1) m.push(d[n - 2]!);
    else {
      const a = d[i - 1]!;
      const b = d[i]!;
      m.push(a * b <= 0 ? 0 : (2 * a * b) / (a + b));
    }
  }
  return (z: number): number => {
    if (z <= xs[0]!) return ys[0]!;
    if (z >= xs[n - 1]!) return ys[n - 1]!;
    let i = 0;
    while (z > xs[i + 1]!) i += 1;
    const h = xs[i + 1]! - xs[i]!;
    const t = (z - xs[i]!) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i]! +
      (t3 - 2 * t2 + t) * h * m[i]! +
      (-2 * t3 + 3 * t2) * ys[i + 1]! +
      (t3 - t2) * h * m[i + 1]!
    );
  };
}

const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));

// ------------------------------------------------------------------ lower body sections
// All heights in metres above the road; z from the nose (-2.0) to the tail (+2.0).

/** Half width in plan: rounded nose, slim waist, wide rear haunches. */
const HALF_WIDTH = spline([
  [-2.0, 0.56],
  [-1.97, 0.72],
  [-1.9, 0.82],
  [-1.75, 0.875],
  [-1.45, 0.9],
  [-1.15, 0.905],
  [-0.75, 0.895],
  [-0.3, 0.885],
  [0.2, 0.885],
  [0.6, 0.9],
  [0.95, 0.935],
  [1.35, 0.95],
  [1.65, 0.94],
  [1.85, 0.895],
  [1.95, 0.8],
  [2.0, 0.68],
]);
/** Underside height (before the wheel wells are cut). */
const BOTTOM = spline([
  [-2.0, 0.34],
  [-1.88, 0.25],
  [-1.7, 0.22],
  [1.75, 0.22],
  [1.9, 0.26],
  [2.0, 0.33],
]);
/**
 * Height of the widest line along the flank. It climbs over the rear wheels so the haunches are
 * widest above the wheel-well tops (the wells would otherwise cut the widest part away).
 */
const SIDE = spline([
  [-2.0, 0.42],
  [-1.85, 0.47],
  [-1.5, 0.53],
  [-1.0, 0.56],
  [0.2, 0.58],
  [0.6, 0.6],
  [1.0, 0.66],
  [1.35, 0.69],
  [1.7, 0.66],
  [1.85, 0.6],
  [2.0, 0.5],
]);
/** Height of the top surface on the centre line (bonnet, scuttle, rear deck). */
const CENTRE_TOP = spline([
  [-2.0, 0.47],
  [-1.95, 0.55],
  [-1.85, 0.6],
  [-1.6, 0.65],
  [-1.15, 0.735],
  [-0.6, 0.8],
  [-0.3, 0.83],
  [1.7, 0.84],
  [1.85, 0.8],
  [1.95, 0.72],
  [2.0, 0.6],
]);
/** How far the front wings (and, gently, the rear haunches) rise above the centre line. */
const WING_RISE = spline([
  [-2.0, 0],
  [-1.9, 0],
  [-1.8, 0.12],
  [-1.6, 0.12],
  [-1.15, 0.1],
  [-0.8, 0.06],
  [-0.5, 0.02],
  [-0.2, 0],
  [0.6, 0],
  [1.0, 0.03],
  [1.4, 0.035],
  [1.8, 0.02],
  [2.0, 0],
]);
/** Superellipse exponent of the upper flank: lower is rounder (round haunches at the back). */
const UPPER_ROUND = spline([
  [-2.0, 2.4],
  [-1.7, 3.0],
  [-1.15, 3.3],
  [-0.4, 4.0],
  [0.4, 4.0],
  [1.0, 3.0],
  [1.4, 2.7],
  [2.0, 2.4],
]);
const LOWER_ROUND = 4.5;
/** Where the upper block of a section starts (radians from the widest line). */
const PHI_SPLIT = 0.6;
/** Inner wall of the wheel wells (|x|). */
const WELL_INNER = 0.5;
/** Section points: lower block (flank below the split, clipped by the wheel wells) and upper block. */
const N_LOWER = 5;
const N_UPPER = 10;

interface Axle {
  readonly z: number;
  readonly r: number;
}

interface LowerSection {
  readonly z: number;
  readonly hw: number;
  readonly yb: number;
  /** Ceiling of the wheel well at this z (equal to yb outside the wells). */
  readonly yw: number;
  readonly ys: number;
  readonly yc: number;
  readonly rise: number;
  readonly wingX: number;
  readonly pu: number;
  readonly xIn: number;
}

function lowerSection(z: number, axles: readonly Axle[]): LowerSection {
  const yb = BOTTOM(z);
  let yw = yb;
  for (const a of axles) {
    const dz = z - a.z;
    if (Math.abs(dz) < a.r) yw = Math.max(yw, TYRE_RADIUS + Math.sqrt(a.r * a.r - dz * dz));
  }
  const hw = HALF_WIDTH(z);
  return {
    z,
    hw,
    yb,
    yw,
    ys: SIDE(z),
    yc: CENTRE_TOP(z),
    rise: WING_RISE(z),
    wingX: 0.6 + 0.12 * clamp01((z + 0.5) / 1.1),
    pu: UPPER_ROUND(z),
    xIn: Math.min(WELL_INNER, 0.6 * hw),
  };
}

/** Top surface height at |x|: the centre line plus the wing/haunch rise towards the sides. */
function topAt(s: LowerSection, x: number): number {
  const ax = Math.abs(x);
  const bump = ax >= s.wingX ? 1 : Math.exp(-(((ax - s.wingX) / 0.2) ** 2));
  return s.yc + s.rise * bump;
}

/** A point on the right flank: phi -π/2 (bottom, x = 0) .. 0 (widest line) .. π/2 (top centre). */
function flank(s: LowerSection, phi: number): [number, number] {
  const c = Math.max(0, Math.cos(phi));
  const sn = Math.sin(phi);
  if (phi < 0) {
    const x = s.hw * c ** (2 / LOWER_ROUND);
    return [x, s.ys - (s.ys - s.yb) * Math.abs(sn) ** (2 / LOWER_ROUND)];
  }
  const x = s.hw * c ** (2 / s.pu);
  return [x, s.ys + (topAt(s, x) - s.ys) * sn ** (2 / s.pu)];
}

/** The phi on the flank (between lo and hi) at height y; y rises with phi. */
function flankPhiAt(s: LowerSection, y: number, lo: number, hi: number): number {
  let a = lo;
  let b = hi;
  for (let i = 0; i < 30; i += 1) {
    const mid = (a + b) / 2;
    if (flank(s, mid)[1] < y) a = mid;
    else b = mid;
  }
  return (a + b) / 2;
}

/**
 * Right half of a section, from the bottom centre to the top centre: the flat floor to the
 * wheel-well wall, the wall up to the well ceiling, the flank above it, then the top surface.
 */
function lowerRightHalf(s: LowerSection): Pt[] {
  // Where the lower flank reaches the floor's inner edge.
  const phiFloor = -Math.acos(Math.min(1, (s.xIn / s.hw) ** (LOWER_ROUND / 2)));
  const yFloorEdge = flank(s, phiFloor)[1];
  let phiStart = phiFloor;
  let wallTop = yFloorEdge;
  if (s.yw > yFloorEdge + 1e-4) {
    phiStart = flank(s, PHI_SPLIT)[1] <= s.yw ? PHI_SPLIT : flankPhiAt(s, s.yw, phiFloor, PHI_SPLIT);
    wallTop = s.yw;
  }
  const pts: Pt[] = [
    [0, s.yb],
    [s.xIn, s.yb],
    [s.xIn, wallTop],
  ];
  for (let i = 0; i < N_LOWER; i += 1) {
    pts.push(flank(s, phiStart + ((PHI_SPLIT - phiStart) * i) / (N_LOWER - 1)));
  }
  for (let i = 1; i <= N_UPPER; i += 1) {
    const phi = PHI_SPLIT + ((Math.PI / 2 - PHI_SPLIT) * i) / N_UPPER;
    const p = flank(s, phi);
    pts.push(i === N_UPPER ? [0, p[1]] : p);
  }
  return pts;
}

/** Outer half width of the full (uncut) section at height y, or -1 if y is outside it. */
function lowerHalfWidthAt(s: LowerSection, y: number): number {
  const steps = 64;
  let prev = flank(s, -Math.PI / 2);
  if (y < prev[1]) return -1;
  for (let i = 1; i <= steps; i += 1) {
    const p = flank(s, -Math.PI / 2 + (Math.PI * i) / steps);
    if (p[1] >= y) {
      const t = (y - prev[1]) / Math.max(1e-6, p[1] - prev[1]);
      return prev[0] + (p[0] - prev[0]) * t;
    }
    prev = p;
  }
  return -1;
}

// ------------------------------------------------------------------ cabin / fastback sections

const CABIN_BASE = 0.78;
const CABIN_TUMBLE = 0.12;
const CABIN_Z0 = -0.64;
const CABIN_Z1 = 1.82;
/** Roof line on the centre: steep windscreen, high rounded roof, long fastback to the tail. */
const CABIN_TOP = spline([
  [-0.64, 0.8],
  [-0.55, 0.86],
  [-0.35, 1.06],
  [-0.18, 1.215],
  [-0.05, 1.275],
  [0.2, 1.3],
  [0.4, 1.295],
  [0.6, 1.265],
  [0.8, 1.2],
  [1.05, 1.1],
  [1.3, 0.99],
  [1.55, 0.9],
  [1.72, 0.84],
  [1.82, 0.8],
]);
const CABIN_HALF_WIDTH = spline([
  [-0.64, 0.7],
  [-0.3, 0.72],
  [0.2, 0.73],
  [0.6, 0.72],
  [1.0, 0.66],
  [1.4, 0.58],
  [1.82, 0.5],
]);
const CABIN_ROUND = spline([
  [-0.6, 3.2],
  [0.2, 3.4],
  [1.0, 2.6],
  [1.8, 2.4],
]);
const N_CABIN = 9;

interface CabinSection {
  readonly z: number;
  readonly w: number;
  readonly h: number;
  readonly p: number;
}

function cabinSection(z: number, inflate = 0): CabinSection {
  return {
    z,
    w: CABIN_HALF_WIDTH(z) + inflate,
    h: Math.max(0.02, CABIN_TOP(z) - CABIN_BASE) + inflate,
    p: CABIN_ROUND(z),
  };
}

/** Cabin surface point: side ±1, phi 0 (base) .. π/2 (roof centre). */
function cabinPoint(c: CabinSection, side: number, phi: number): V3 {
  const t = Math.sin(phi) ** (2 / c.p);
  const x = side * c.w * (1 - CABIN_TUMBLE * t) * Math.max(0, Math.cos(phi)) ** (2 / c.p);
  return [x, CABIN_BASE + c.h * t, c.z];
}

/** The phi of a cabin section at height y (clamped to the section). */
function cabinPhiAt(c: CabinSection, y: number): number {
  const t = clamp01((y - CABIN_BASE) / c.h);
  return Math.asin(Math.min(1, t ** (c.p / 2)));
}

/** The cabin surface height at x (on the right side; |x| is used). */
function cabinYAtX(c: CabinSection, x: number): number {
  let a = 0;
  let b = Math.PI / 2;
  for (let i = 0; i < 30; i += 1) {
    const mid = (a + b) / 2;
    if (cabinPoint(c, 1, mid)[0] > Math.abs(x)) a = mid;
    else b = mid;
  }
  return cabinPoint(c, 1, (a + b) / 2)[1];
}

// ------------------------------------------------------------------ geometry builders

/**
 * A skin through rings of points: rings[j][i]. Each ring runs up the right side and down the
 * left (as the section builders produce them), so the faces point outwards. `closed` joins the
 * last point of a ring to the first; `caps` closes the first and last rings with a fan.
 */
function loft(rings: readonly V3[][], closed: boolean, caps: boolean): THREE.BufferGeometry {
  const n = rings[0]!.length;
  const positions: number[] = [];
  for (const ring of rings) for (const p of ring) positions.push(p[0], p[1], p[2]);
  const index: number[] = [];
  const at = (j: number, i: number): number => j * n + (i % n);
  const span = closed ? n : n - 1;
  for (let j = 0; j < rings.length - 1; j += 1) {
    for (let i = 0; i < span; i += 1) {
      const a = at(j, i);
      const b = at(j, i + 1);
      const c = at(j + 1, i);
      const d = at(j + 1, i + 1);
      index.push(a, b, c, b, d, c);
    }
  }
  if (caps) {
    for (const [j, front] of [
      [0, true],
      [rings.length - 1, false],
    ] as const) {
      const ring = rings[j]!;
      const centre = ring.reduce((acc, p) => [acc[0] + p[0] / n, acc[1] + p[1] / n, acc[2] + p[2] / n], [0, 0, 0]);
      const ci = positions.length / 3;
      positions.push(centre[0], centre[1], centre[2]);
      for (let i = 0; i < n; i += 1) {
        const a = at(j, i);
        const b = at(j, i + 1);
        if (front) index.push(ci, b, a);
        else index.push(ci, a, b);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/**
 * A smooth sheet through a grid of points (rows[j][i]); faces are turned to point along
 * `outward(point)` (tested on the middle cell).
 */
function sheet(rows: readonly V3[][], outward: (p: THREE.Vector3) => THREE.Vector3): THREE.BufferGeometry {
  const nj = rows.length;
  const ni = rows[0]!.length;
  const positions: number[] = [];
  for (const row of rows) for (const p of row) positions.push(p[0], p[1], p[2]);
  let flip = false;
  {
    const j = Math.floor((nj - 1) / 2);
    const i = Math.floor((ni - 1) / 2);
    const a = new THREE.Vector3(...rows[j]![i]!);
    const b = new THREE.Vector3(...rows[j]![i + 1]!);
    const c = new THREE.Vector3(...rows[j + 1]![i]!);
    const normal = b.clone().sub(a).cross(c.clone().sub(a));
    flip = normal.dot(outward(a)) < 0;
  }
  const index: number[] = [];
  for (let j = 0; j < nj - 1; j += 1) {
    for (let i = 0; i < ni - 1; i += 1) {
      const a = j * ni + i;
      const b = a + 1;
      const c = a + ni;
      const d = c + 1;
      if (flip) index.push(a, c, b, b, c, d);
      else index.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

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

/** A generic five-petal forged alloy: polished lip and spokes, black between them, a silver cap. */
function rimTexture(): THREE.Texture | null {
  return canvasTexture(128, 128, (ctx) => {
    const c = 64;
    ctx.fillStyle = "#1a1a1c";
    ctx.fillRect(0, 0, 128, 128);
    // Polished outer lip.
    const lip = ctx.createRadialGradient(c - 14, c - 16, 10, c, c, 63);
    lip.addColorStop(0, "#ffffff");
    lip.addColorStop(0.75, "#c9ced4");
    lip.addColorStop(1, "#8a9097");
    ctx.fillStyle = lip;
    ctx.beginPath();
    ctx.arc(c, c, 62, 0, Math.PI * 2);
    ctx.fill();
    // Black centre between the spokes.
    ctx.fillStyle = "#141518";
    ctx.beginPath();
    ctx.arc(c, c, 53, 0, Math.PI * 2);
    ctx.fill();
    // Five broad petal spokes, narrow at the hub and wide at the rim.
    const petal = ctx.createLinearGradient(0, -14, 0, 54);
    petal.addColorStop(0, "#e9ecef");
    petal.addColorStop(1, "#aeb4bb");
    ctx.fillStyle = petal;
    for (let i = 0; i < 5; i += 1) {
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate((i / 5) * Math.PI * 2);
      ctx.beginPath();
      ctx.moveTo(-8, 14);
      ctx.quadraticCurveTo(-26, 34, -21, 54);
      ctx.lineTo(21, 54);
      ctx.quadraticCurveTo(26, 34, 8, 14);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    // Hub and cap.
    ctx.fillStyle = "#c3c8ce";
    ctx.beginPath();
    ctx.arc(c, c, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#2a2d31";
    for (let i = 0; i < 5; i += 1) {
      const a = ((i + 0.5) / 5) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(c + Math.sin(a) * 14, c - Math.cos(a) * 14, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#e3e6ea";
    ctx.beginPath();
    ctx.arc(c, c, 8, 0, Math.PI * 2);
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

/** Which way a ribbon faces: -1 the nose (-Z), +1 the tail (+Z). */
type End = -1 | 1;

export class CarModel {
  /** Root of the exterior; add it to the car's object. */
  readonly group = new THREE.Group();

  private readonly wheels: Wheel[] = [];
  private readonly brake: THREE.MeshBasicMaterial;
  private readonly reverse: THREE.MeshBasicMaterial;
  private readonly indicatorLeft: THREE.MeshBasicMaterial;
  private readonly indicatorRight: THREE.MeshBasicMaterial;
  private readonly lens: THREE.MeshBasicMaterial;
  private readonly axles: Axle[];
  private spinAngle = 0;
  private steerAngle = 0;

  constructor() {
    this.group.name = "car-model";
    const paint = new THREE.MeshPhongMaterial({ color: COLORS.paint, specular: 0x9a9a9a, shininess: 95 });
    const trim = new THREE.MeshPhongMaterial({ color: COLORS.trim, specular: 0x222222, shininess: 20, side: THREE.DoubleSide });
    const glass = new THREE.MeshPhongMaterial({ color: COLORS.glass, specular: 0xaabbcc, shininess: 120 });
    const chrome = new THREE.MeshPhongMaterial({ color: COLORS.chrome, specular: 0xffffff, shininess: 120 });
    const plateMap = plateTexture();
    const plate = new THREE.MeshLambertMaterial(plateMap ? { map: plateMap } : { color: 0xf5c518 });
    this.brake = new THREE.MeshBasicMaterial({ color: COLORS.brakeOff });
    this.reverse = new THREE.MeshBasicMaterial({ color: COLORS.reverseOff });
    this.indicatorLeft = new THREE.MeshBasicMaterial({ color: COLORS.amberOff });
    this.indicatorRight = new THREE.MeshBasicMaterial({ color: COLORS.amberOff });
    this.lens = new THREE.MeshBasicMaterial({ color: COLORS.lensOff });

    const v = GameConfig.vehicle;
    // Rear axle sits rearOverhang ahead of the tail (+Z is backwards); front axle one wheelbase ahead.
    const rearAxleZ = v.bodyLength / 2 - v.rearOverhang;
    const frontAxleZ = rearAxleZ - v.wheelbase;
    const track = v.bodyWidth - 0.35;
    // Wheel-well radii: snug at the front, a little more flared over the rear haunches.
    this.axles = [
      { z: frontAxleZ, r: 0.4 },
      { z: rearAxleZ, r: 0.41 },
    ];

    const paintParts: THREE.BufferGeometry[] = [];
    const trimParts: THREE.BufferGeometry[] = [];
    const glassParts: THREE.BufferGeometry[] = [];
    const chromeParts: THREE.BufferGeometry[] = [];
    const plateParts: THREE.BufferGeometry[] = [];
    const lensParts: THREE.BufferGeometry[] = [];
    const brakeParts: THREE.BufferGeometry[] = [];
    const reverseParts: THREE.BufferGeometry[] = [];
    const leftParts: THREE.BufferGeometry[] = [];
    const rightParts: THREE.BufferGeometry[] = [];

    // ------------------------------------------------------------ lower body loft
    const zs: number[] = [];
    const zFront = -v.bodyLength / 2;
    const zRear = v.bodyLength / 2;
    const steps = 46;
    for (let i = 0; i <= steps; i += 1) zs.push(zFront + ((zRear - zFront) * i) / steps);
    // Extra sections round the nose and tail and at the wheel-well edges (where the floor steps up).
    zs.push(zFront + 0.015, zFront + 0.04, zRear - 0.04, zRear - 0.015);
    for (const a of this.axles) zs.push(a.z - a.r - 0.003, a.z - a.r + 0.003, a.z + a.r - 0.003, a.z + a.r + 0.003);
    zs.sort((a, b) => a - b);
    const lowerRings: V3[][] = zs.map((z) => {
      const right = lowerRightHalf(lowerSection(z, this.axles));
      const ring: V3[] = right.map(([x, y]) => [x, y, z]);
      for (let i = right.length - 2; i >= 1; i -= 1) ring.push([-right[i]![0], right[i]![1], z]);
      return ring;
    });
    paintParts.push(loft(lowerRings, true, true));

    // ------------------------------------------------------------ cabin / fastback loft
    const cabinSteps = 34;
    const cabinRings: V3[][] = [];
    for (let j = 0; j <= cabinSteps; j += 1) {
      const c = cabinSection(CABIN_Z0 + ((CABIN_Z1 - CABIN_Z0) * j) / cabinSteps);
      const ring: V3[] = [];
      for (let i = 0; i < N_CABIN; i += 1) ring.push(cabinPoint(c, 1, ((Math.PI / 2) * i) / (N_CABIN - 1)));
      for (let i = N_CABIN - 2; i >= 0; i -= 1) ring.push(cabinPoint(c, -1, ((Math.PI / 2) * i) / (N_CABIN - 1)));
      cabinRings.push(ring);
    }
    paintParts.push(loft(cabinRings, false, false));

    // ------------------------------------------------------------ windows, frames, grille (cabin patches)
    const cabinOut = (p: THREE.Vector3): THREE.Vector3 => new THREE.Vector3(p.x, p.y - (CABIN_BASE - 0.1), 0);
    /** A patch over the roof (both sides): from height yLo(z) on the left, over the top, to yLo(z) on the right. */
    const topPatch = (z0: number, z1: number, yLo: (z: number) => number, inflate: number, nz = 7, nu = 9): THREE.BufferGeometry => {
      const rows: V3[][] = [];
      for (let j = 0; j < nz; j += 1) {
        const c = cabinSection(z0 + ((z1 - z0) * j) / (nz - 1), inflate);
        const phiLo = cabinPhiAt(c, yLo(c.z));
        const row: V3[] = [];
        for (let i = 0; i < nu; i += 1) {
          const u = -1 + (2 * i) / (nu - 1);
          row.push(cabinPoint(c, u < 0 ? -1 : 1, phiLo + (Math.PI / 2 - phiLo) * (1 - Math.abs(u))));
        }
        rows.push(row);
      }
      return sheet(rows, cabinOut);
    };
    /** A patch on one side of the cabin, between heights yLo and yHi(z). */
    const sidePatch = (
      side: number,
      z0: number,
      z1: number,
      yLo: number,
      yHi: (z: number) => number,
      inflate: number,
      nz = 8,
      ny = 5,
    ): THREE.BufferGeometry => {
      const rows: V3[][] = [];
      for (let j = 0; j < nz; j += 1) {
        const c = cabinSection(z0 + ((z1 - z0) * j) / (nz - 1), inflate);
        const hi = Math.max(yLo, yHi(c.z));
        const lo = Math.min(yLo, hi);
        const phiLo = cabinPhiAt(c, lo);
        const phiHi = cabinPhiAt(c, hi);
        const row: V3[] = [];
        for (let i = 0; i < ny; i += 1) row.push(cabinPoint(c, side, phiLo + ((phiHi - phiLo) * i) / (ny - 1)));
        rows.push(row);
      }
      return sheet(rows, cabinOut);
    };
    // The A-pillar line: from the scuttle corner up and back to the roof corner.
    const pillarA = (z: number): number => 0.87 + (z + 0.48) * 0.868;
    // Windscreen: everything above the A-pillars, up to the header at the roof.
    let screenZ0 = CABIN_Z0;
    while (CABIN_TOP(screenZ0) < 0.885) screenZ0 += 0.005;
    const screenLo = (z: number): number => Math.max(0.87, pillarA(z) + 0.02);
    glassParts.push(topPatch(screenZ0, -0.1, screenLo, 0.008));
    trimParts.push(topPatch(screenZ0 - 0.02, -0.075, (z) => screenLo(z) - 0.025, 0.004));
    // Rear window down the fastback (rounded ends).
    const rearDepth = (z: number, mid: number, half: number, depth: number): number =>
      depth * Math.sqrt(Math.max(0, 1 - ((z - mid) / half) ** 4));
    glassParts.push(topPatch(0.58, 1.22, (z) => CABIN_TOP(z) - rearDepth(z, 0.9, 0.32, 0.075), 0.008));
    trimParts.push(topPatch(0.555, 1.245, (z) => CABIN_TOP(z) - rearDepth(z, 0.9, 0.345, 0.095), 0.004));
    // Engine-lid grille (black) with chrome slats.
    trimParts.push(topPatch(1.36, 1.7, (z) => CABIN_TOP(z) - rearDepth(z, 1.53, 0.17, 0.06), 0.004, 6, 7));
    for (let i = 0; i < 7; i += 1) {
      const x = -0.24 + i * 0.08;
      const za = 1.41;
      const zb = 1.65;
      const ya = cabinYAtX(cabinSection(za, 0.012), x);
      const yb = cabinYAtX(cabinSection(zb, 0.012), x);
      const len = Math.hypot(zb - za, yb - ya);
      const slat = new THREE.BoxGeometry(0.022, 0.01, len);
      chromeParts.push(placed(slat, x, (ya + yb) / 2, (za + zb) / 2, Math.atan2(-(yb - ya), zb - za)));
    }
    // Side windows: door glass up to the A-pillar and roof rail, then a quarter window sweeping
    // down with the fastback. Black frames behind, a chrome strip along the belt line.
    const doorTop = (z: number): number => Math.min(pillarA(z) - 0.03, CABIN_TOP(z) - 0.07);
    const quarterTop = (z: number): number => Math.min(CABIN_TOP(z) - 0.07, 0.9 + (0.98 - z) * 0.95);
    for (const s of [-1, 1]) {
      glassParts.push(sidePatch(s, -0.47, 0.3, 0.9, doorTop, 0.008));
      glassParts.push(sidePatch(s, 0.36, 0.98, 0.9, quarterTop, 0.008));
      trimParts.push(sidePatch(s, -0.5, 0.33, 0.882, (z) => doorTop(z) + 0.02, 0.004));
      trimParts.push(sidePatch(s, 0.33, 1.01, 0.882, (z) => quarterTop(z) + 0.02, 0.004));
      chromeParts.push(sidePatch(s, -0.47, 0.98, 0.866, () => 0.878, 0.006, 8, 2));
    }

    // ------------------------------------------------------------ surface queries for the trim
    const sectionAt = (z: number): LowerSection => lowerSection(z, []);
    /** The body's outer x at height y and section z. */
    const flankX = (y: number, z: number): number => lowerHalfWidthAt(sectionAt(z), y);
    /** The body surface z at (x, y), searched from the nose (-1) or the tail (+1) inwards. */
    const surfaceZ = (x: number, y: number, end: End): number => {
      const inside = (z: number): boolean => flankX(y, z) >= Math.abs(x);
      let outer = end * (v.bodyLength / 2);
      if (inside(outer)) return outer;
      let inner = outer;
      while (Math.abs(inner) > 1.2) {
        inner -= end * 0.02;
        if (inside(inner)) break;
        outer = inner;
      }
      for (let i = 0; i < 12; i += 1) {
        const mid = (outer + inner) / 2;
        if (inside(mid)) inner = mid;
        else outer = mid;
      }
      return inner;
    };
    /** A strip on the nose or tail between x0..x1 and y0..y1, following the surface. */
    const ribbon = (x0: number, x1: number, y0: number, y1: number, end: End, lift: number, nx = 5, ny = 2): THREE.BufferGeometry => {
      const rows: V3[][] = [];
      for (let j = 0; j < ny; j += 1) {
        const y = y0 + ((y1 - y0) * j) / (ny - 1);
        const row: V3[] = [];
        for (let i = 0; i < nx; i += 1) {
          const x = x0 + ((x1 - x0) * i) / (nx - 1);
          row.push([x, y, surfaceZ(x, y, end) + end * lift]);
        }
        rows.push(row);
      }
      return sheet(rows, () => new THREE.Vector3(0, 0, end));
    };
    /** A thin vertical strip on the flank at z, from y0 to y1. */
    const flankStrip = (side: number, z: number, y0: number, y1: number, width: number, lift: number, ny = 5): THREE.BufferGeometry => {
      const rows: V3[][] = [];
      for (const dz of [-width / 2, width / 2]) {
        const row: V3[] = [];
        for (let i = 0; i < ny; i += 1) {
          const y = y0 + ((y1 - y0) * i) / (ny - 1);
          row.push([side * (flankX(y, z + dz) + lift), y, z + dz]);
        }
        rows.push(row);
      }
      return sheet(rows, () => new THREE.Vector3(side, 0, 0));
    };

    // ------------------------------------------------------------ nose
    // Round upright headlamps at the front of the wings: a body-colour bucket that runs back into
    // the wing, a chrome bezel and a slightly domed lens (glows when the lights are on).
    const lensZ = surfaceZ(LAMP_X, LAMP_Y - LAMP_R, -1) - 0.015;
    const lampCap = Math.asin(LAMP_R / 0.2);
    for (const s of [-1, 1]) {
      const x = s * LAMP_X;
      const bucket = new THREE.CylinderGeometry(LAMP_R + 0.023, 0.06, 0.3, 16, 1, false);
      bucket.rotateX(-Math.PI / 2); // +Y (the wide end) to -Z
      paintParts.push(placed(bucket, x, LAMP_Y, lensZ + 0.15));
      chromeParts.push(placed(new THREE.TorusGeometry(LAMP_R + 0.009, 0.011, 4, 16), x, LAMP_Y, lensZ - 0.003));
      const lens = new THREE.SphereGeometry(0.2, 16, 3, 0, Math.PI * 2, 0, lampCap);
      lens.rotateX(-Math.PI / 2); // cap from +Y to -Z
      lens.translate(0, 0, 0.2 * Math.cos(lampCap));
      lensParts.push(placed(lens, x, LAMP_Y, lensZ));
    }
    // Black lower valance, amber indicators, the plate on its holder.
    trimParts.push(ribbon(-0.64, 0.64, 0.3, 0.355, -1, 0.006, 9, 2));
    for (const s of [-1, 1]) {
      const amber = ribbon(s < 0 ? -0.64 : 0.48, s < 0 ? -0.48 : 0.64, 0.4, 0.445, -1, 0.006, 4, 2);
      (s < 0 ? leftParts : rightParts).push(amber);
    }
    const plateGeom = (vStart: number, h: number): THREE.BufferGeometry => {
      const g = new THREE.PlaneGeometry(0.5, h);
      const uv = g.getAttribute("uv");
      for (let i = 0; i < uv.count; i += 1) uv.setY(i, vStart + uv.getY(i) * 0.5);
      return g;
    };
    const frontPlateZ = surfaceZ(0, 0.415, -1) - 0.012;
    trimParts.push(placed(roundedBox(0.54, 0.12, 0.02, 0.008), 0, 0.415, frontPlateZ + 0.008));
    plateParts.push(placed(plateGeom(0.5, 0.1), 0, 0.415, frontPlateZ - 0.004, 0, Math.PI));

    // ------------------------------------------------------------ tail
    // Slim full-width red light bar between the tail lamps; from the centre out each lamp has
    // reverse, brake/tail and indicator. Black valance, plate, twin exhausts, a small ducktail lip.
    brakeParts.push(ribbon(-0.47, 0.47, 0.668, 0.702, 1, 0.006, 9, 2));
    for (const s of [-1, 1]) {
      const span = (a: number, b: number): [number, number] => (s < 0 ? [-b, -a] : [a, b]);
      const [r0, r1] = span(0.46, 0.53);
      reverseParts.push(ribbon(r0, r1, 0.645, 0.725, 1, 0.007, 2, 2));
      const [b0, b1] = span(0.53, 0.71);
      brakeParts.push(ribbon(b0, b1, 0.64, 0.73, 1, 0.007, 4, 2));
      const [a0, a1] = span(0.71, 0.8);
      (s < 0 ? leftParts : rightParts).push(ribbon(a0, a1, 0.64, 0.73, 1, 0.007, 3, 2));
    }
    trimParts.push(ribbon(-0.68, 0.68, 0.26, 0.36, 1, 0.006, 9, 2));
    const rearPlateZ = surfaceZ(0, 0.475, 1) + 0.012;
    trimParts.push(placed(roundedBox(0.54, 0.135, 0.02, 0.008), 0, 0.475, rearPlateZ - 0.008));
    plateParts.push(placed(plateGeom(0, 0.115), 0, 0.475, rearPlateZ + 0.004));
    for (const x of [-0.5, -0.38]) {
      const tip = new THREE.CylinderGeometry(0.04, 0.045, 0.16, 12, 1, true);
      tip.rotateX(Math.PI / 2);
      chromeParts.push(placed(tip, x, 0.275, surfaceZ(x, 0.3, 1) + 0.01));
    }
    {
      const z = 1.88;
      const y = topAt(sectionAt(z), 0) + 0.012;
      paintParts.push(placed(roundedBox(1.0, 0.03, 0.15, 0.012), 0, y, z, -0.2));
    }

    // ------------------------------------------------------------ flanks
    for (const s of [-1, 1]) {
      // Door shut lines.
      trimParts.push(flankStrip(s, -0.52, 0.3, 0.79, 0.008, 0.002));
      trimParts.push(flankStrip(s, 0.34, 0.3, 0.79, 0.008, 0.002));
      // Chrome door handle near the rear of the door.
      const hx = s * (flankX(0.775, 0.22) + 0.008);
      chromeParts.push(placed(roundedBox(0.018, 0.028, 0.13, 0.008), hx, 0.775, 0.22));
      // Side repeaters on the front wings.
      const rz = -1.66;
      const repeater = placed(roundedBox(0.016, 0.03, 0.07, 0.007), s * (flankX(0.6, rz) + 0.004), 0.6, rz);
      (s < 0 ? leftParts : rightParts).push(repeater);
      // Small round door mirror on a chrome stalk.
      const mz = -0.4;
      const baseX = flankX(0.8, mz) - 0.06;
      const stalk = new THREE.CylinderGeometry(0.012, 0.016, 0.15, 6);
      chromeParts.push(placed(stalk, s * (baseX + 0.06), 0.86, mz, 0, 0, -s * 1.05));
      const head = new THREE.SphereGeometry(0.068, 12, 6);
      head.scale(1, 0.85, 0.7);
      const headX = s * (baseX + 0.13);
      paintParts.push(placed(head, headX, 0.9, mz));
      const face = new THREE.CircleGeometry(0.056, 12);
      chromeParts.push(placed(face, headX, 0.9, mz + 0.05));
    }

    // Black wheel-well liners under the ceilings, so the wells look dark instead of red.
    for (const a of this.axles) {
      const outer = HALF_WIDTH(a.z) + 0.004;
      const len = outer - WELL_INNER;
      // Theta π..2π covers x ≤ 0 round the cylinder's Y axis; turning about Z by -π/2 moves the
      // axis to X and that half to y ≥ 0 (the top of the well).
      const liner = new THREE.CylinderGeometry(a.r - 0.012, a.r - 0.012, len, 14, 1, true, Math.PI, Math.PI);
      liner.rotateZ(-Math.PI / 2);
      for (const s of [-1, 1]) trimParts.push(placed(liner.clone(), s * (WELL_INNER + len / 2), TYRE_RADIUS, a.z));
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
    mesh(lensParts, this.lens, "car-headlamps", false);
    mesh(brakeParts, this.brake, "car-brake-lamps", false);
    mesh(reverseParts, this.reverse, "car-reverse-lamps", false);
    mesh(leftParts, this.indicatorLeft, "car-indicators-left", false);
    mesh(rightParts, this.indicatorRight, "car-indicators-right", false);

    // ------------------------------------------------------------ wheels
    const tyreProfile = [
      [0.21, -0.112],
      [0.265, -0.116],
      [0.298, -0.1],
      [TYRE_RADIUS, -0.068],
      [TYRE_RADIUS, 0.068],
      [0.298, 0.1],
      [0.265, 0.116],
      [0.21, 0.112],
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
      rimMap ? { map: rimMap, specular: 0x999999, shininess: 70 } : { color: COLORS.chrome },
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

  /** Spin and steer the wheels and light the lamps for one frame. */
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

    // Round headlamps glow when the lights are on; the tail lamps glow dimly with them.
    this.lens.color.setHex(input.headlights ? COLORS.lensOn : COLORS.lensOff);
    this.brake.color.setHex(input.braking ? COLORS.brakeOn : input.headlights ? COLORS.brakeTail : COLORS.brakeOff);
    this.reverse.color.setHex(input.reversing ? COLORS.reverseOn : COLORS.reverseOff);
    this.indicatorLeft.color.setHex(input.signalLeft ? COLORS.amberOn : COLORS.amberOff);
    this.indicatorRight.color.setHex(input.signalRight ? COLORS.amberOn : COLORS.amberOff);
  }
}
