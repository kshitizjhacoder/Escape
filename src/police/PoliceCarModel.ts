import * as THREE from "three";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GameConfig } from "../core/GameConfig";
import type { BodyPose } from "../vehicle/PlayerVehicle";
import type { VehicleInput, VehicleState } from "../vehicle/VehiclePhysics";

/**
 * A pursuing police car seen from outside: a generic boxy three-box saloon in white, with a blue
 * and yellow side band, POLICE on the doors, bonnet and boot, a black push bumper and a red and
 * blue roof light bar. No real force's crest or car make. Car-local frame as everywhere else: the
 * nose points to -Z, +X is the car's right, +Y is up, the origin is the body's centre on the road.
 *
 * The livery is painted on one canvas and projected straight onto the body panels (sides from the
 * side, bonnet and boot from above), so there are no decal layers that could flicker at distance.
 *
 * Geometry, textures and the unchanging materials are shared by all police cars and freed when
 * the last one is disposed. Lamps change only their colour, so flashing never rebuilds a shader,
 * and there are no real lights: the glow is sprites (additive at night) and, at night, a pool on the road.
 */

/** What the model shows each frame. */
export interface PoliceUnitView {
  readonly state: VehicleState;
  readonly pose: BodyPose;
  readonly input: VehicleInput;
  readonly wrecked: boolean;
}

const COLORS = {
  body: 0xffffff,
  bodyWrecked: 0x4a4644,
  trim: 0x101113,
  glass: 0x0b1018,
  lensDay: 0xc9d3da,
  lensNight: 0xfffbe8,
  lensWrecked: 0x3a3d40,
  brakeOff: 0x6a0d10,
  brakeTail: 0xa81418,
  brakeOn: 0xff2a22,
  brakeWrecked: 0x240608,
  redOff: 0x5c0c10,
  redOn: 0xff2418,
  blueOff: 0x0b1f66,
  blueOn: 0x2f6bff,
  beaconWrecked: 0x14141a,
} as const;

const TYRE_RADIUS = 0.31;
const WELL_RADIUS = 0.385;
/** Inner wall of the wheel wells (|x|). */
const WELL_INNER = 0.52;
/** Ends of the bodywork; the push bumper fills the rest of the 4 m up to the nose. */
const NOSE = -1.91;
const TAIL = 1.97;

type V3 = [number, number, number];
type Pt = readonly [number, number];

/** Straight lines through (z, value) points, held flat outside the first and last point. */
function lerpTable(points: readonly Pt[]): (z: number) => number {
  return (z) => {
    let previous = points[0]!;
    if (z <= previous[0]) return previous[1];
    for (const p of points) {
      if (z <= p[0]) return previous[1] + ((p[1] - previous[1]) * (z - previous[0])) / Math.max(1e-6, p[0] - previous[0]);
      previous = p;
    }
    return previous[1];
  };
}

/** Half width in plan: squared-off nose and tail with rounded corners. */
const HALF_WIDTH = lerpTable([
  [NOSE, 0.79],
  [-1.88, 0.85],
  [-1.8, 0.895],
  [-1.6, 0.925],
  [-1.2, 0.94],
  [1.5, 0.945],
  [1.8, 0.925],
  [1.9, 0.895],
  [1.95, 0.85],
  [TAIL, 0.8],
]);
/** Centre line of the bonnet, the waist (under the cabin) and the boot lid. */
const TOP = lerpTable([
  [NOSE, 0.68],
  [-1.88, 0.735],
  [-1.8, 0.775],
  [-1.6, 0.815],
  [-1.2, 0.86],
  [-0.8, 0.9],
  [1.2, 0.955],
  [1.88, 0.955],
  [1.94, 0.93],
  [TAIL, 0.88],
]);
const BOTTOM = lerpTable([
  [NOSE, 0.27],
  [-1.7, 0.21],
  [1.75, 0.21],
  [TAIL, 0.3],
]);
/** Side panel: (share of the height from sill to shoulder, share of the half width). */
const SIDE_PROFILE: readonly Pt[] = [
  [0, 0.945],
  [0.12, 0.975],
  [0.45, 0.998],
  [0.74, 1],
  [1, 0.972],
];
const sideWidth = lerpTable(SIDE_PROFILE);

// ------------------------------------------------------------------ livery atlas
// 256 px per metre. Rows: right side, left side, top (z along the picture), then rear and front
// faces next to each other, then plain colour swatches and the two number plates.

const ATLAS_W = 1024;
const ATLAS_H = 1344;
const PX = 256;
const ROW = { right: 0, left: 256, top: 512, ends: 1024, swatch: 1280 } as const;
const SWATCH = { white: 0, dark: 1, silver: 2, amber: 3 } as const;
type Swatch = keyof typeof SWATCH;

const toUv = (px: number, py: number): Pt => [px / ATLAS_W, 1 - py / ATLAS_H];
const swatchUv = (s: Swatch): Pt => toUv(SWATCH[s] * 64 + 32, ROW.swatch + 32);
/** The side as a viewer beside the car sees it: the nose is on the right of the right side. */
const sideUv = (side: number, y: number, z: number): Pt =>
  toUv((side > 0 ? 2 - z : 2 + z) * PX, (side > 0 ? ROW.right : ROW.left) + (1 - y) * PX);
const topUv = (x: number, z: number): Pt => toUv((z + 2) * PX, ROW.top + (1 - x) * PX);
const rearUv = (x: number, y: number): Pt => toUv((x + 1) * PX, ROW.ends + (1 - y) * PX);
const frontUv = (x: number, y: number): Pt => toUv(512 + (1 - x) * PX, ROW.ends + (1 - y) * PX);

const PAINT = { white: "#f3f5f7", blue: "#0b3fb4", yellow: "#ffd21f", dark: "#17181b", line: "#8d949c" } as const;

function drawLivery(ctx: CanvasRenderingContext2D, axles: readonly number[]): void {
  ctx.fillStyle = PAINT.white;
  ctx.fillRect(0, 0, ATLAS_W, ATLAS_H);
  const word = (text: string, height: number, width: number): void => {
    // `height` is the capital height in pixels; Arial capitals are about 0.72 of the font size.
    ctx.font = `900 ${Math.round(height / 0.72)}px Arial, Helvetica, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.save();
    ctx.scale(width / ctx.measureText(text).width, 1);
    ctx.fillText(text, 0, height / 2);
    ctx.restore();
  };

  for (const side of [1, -1]) {
    const row = side > 0 ? ROW.right : ROW.left;
    const px = (z: number): number => (side > 0 ? 2 - z : 2 + z) * PX;
    const py = (y: number): number => row + (1 - y) * PX;
    const shape = (color: string, points: readonly Pt[]): void => {
      ctx.fillStyle = color;
      ctx.beginPath();
      points.forEach(([z, y], i) => (i === 0 ? ctx.moveTo(px(z), py(y)) : ctx.lineTo(px(z), py(y))));
      ctx.closePath();
      ctx.fill();
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, row, ATLAS_W, 256);
    ctx.clip();
    // Blue band from the front wing to the tail, cut on the slant, with a yellow edge underneath.
    shape(PAINT.yellow, [[-1.62, 0.4], [2, 0.4], [2, 0.46], [-1.58, 0.46]]);
    shape(PAINT.blue, [[-1.55, 0.46], [2, 0.46], [2, 0.8], [-1.28, 0.8]]);
    // Slanted breaks at both ends of the doors: white, yellow, white.
    for (const z of [-0.74, 1.06]) {
      const bar = (color: string, a: number, b: number): void =>
        shape(color, [[z + a, 0.46], [z + b, 0.46], [z + b + 0.21, 0.8], [z + a + 0.21, 0.8]]);
      bar(PAINT.white, -0.09, 0.09);
      bar(PAINT.yellow, -0.05, 0.05);
    }
    // Sills and the lower bumpers.
    shape(PAINT.dark, [[-2, 0], [2, 0], [2, 0.29], [-2, 0.29]]);
    // Panel gaps: two doors, and the bumper joints ahead of and behind the wheels.
    ctx.strokeStyle = "rgba(20,24,34,0.6)";
    ctx.lineWidth = 2;
    for (const z of [-0.72, 0.16, 0.9]) {
      ctx.beginPath();
      ctx.moveTo(px(z), py(0.29));
      ctx.lineTo(px(z), py(1));
      ctx.stroke();
    }
    for (const z of [-1.62, 1.8]) {
      ctx.beginPath();
      ctx.moveTo(px(z), py(0.29));
      ctx.lineTo(px(z), py(0.62));
      ctx.stroke();
    }
    // Dark lips round the wheel arches.
    ctx.lineWidth = 10;
    ctx.strokeStyle = PAINT.dark;
    for (const z of axles) {
      ctx.beginPath();
      ctx.arc(px(z), py(TYRE_RADIUS), WELL_RADIUS * PX, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = "#ffffff";
    ctx.save();
    ctx.translate(px(0.16), py(0.625));
    word("POLICE", 0.225 * PX, 1.2 * PX);
    ctx.restore();
    ctx.restore();
  }

  // Bonnet (read from in front of the car) and boot lid (read from behind it).
  const onTop = (z: number, turn: number, height: number, width: number): void => {
    ctx.save();
    ctx.translate((z + 2) * PX, ROW.top + PX);
    ctx.rotate(turn);
    ctx.fillStyle = PAINT.blue;
    word("POLICE", height * PX, width * PX);
    ctx.restore();
  };
  onTop(-1.27, Math.PI / 2, 0.36, 1.25);
  onTop(1.64, -Math.PI / 2, 0.27, 1.2);
  ctx.strokeStyle = PAINT.line;
  ctx.lineWidth = 2;
  ctx.strokeRect(0.17 * PX, ROW.top + 0.22 * PX, 0.98 * PX, 1.56 * PX);
  ctx.strokeRect(3.4 * PX, ROW.top + 0.22 * PX, 0.53 * PX, 1.56 * PX);

  // Rear face: a blue panel between the lamps with POLICE; dark lower bumpers at both ends.
  ctx.fillStyle = PAINT.blue;
  ctx.fillRect(0.5 * PX, ROW.ends + 0.17 * PX, 1.0 * PX, 0.21 * PX);
  ctx.fillStyle = PAINT.yellow;
  ctx.fillRect(0.5 * PX, ROW.ends + 0.38 * PX, 1.0 * PX, 0.03 * PX);
  ctx.save();
  ctx.translate(PX, ROW.ends + 0.275 * PX);
  ctx.fillStyle = "#ffffff";
  word("POLICE", 0.13 * PX, 0.78 * PX);
  ctx.restore();
  ctx.fillStyle = PAINT.dark;
  ctx.fillRect(0, ROW.ends + 0.6 * PX, ATLAS_W, 0.4 * PX);

  const swatches: Record<Swatch, string> = { white: PAINT.white, dark: "#0c0d0f", silver: "#b9c0c7", amber: "#ff9a1a" };
  for (const [name, i] of Object.entries(SWATCH)) {
    ctx.fillStyle = swatches[name as Swatch];
    ctx.fillRect(i * 64, ROW.swatch, 64, 64);
  }
  for (const [x, color] of [
    [512, "#f4f4ee"],
    [768, "#f5c518"],
  ] as const) {
    ctx.fillStyle = color;
    ctx.fillRect(x, ROW.swatch, 256, 64);
    ctx.save();
    ctx.translate(x + 128, ROW.swatch + 32);
    ctx.fillStyle = "#111111";
    word("PATROL", 36, 190);
    ctx.restore();
  }
}

function liveryTexture(axles: readonly number[]): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_W;
  canvas.height = ATLAS_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  drawLivery(ctx, axles);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** A soft round spot, white with fading alpha: lamp glows, smoke and the contact shadow. From data, so it needs no canvas. */
function spotTexture(): THREE.DataTexture {
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      const r = Math.min(1, Math.hypot(i - 31.5, j - 31.5) / 31);
      const at = (j * n + i) * 4;
      data[at] = data[at + 1] = data[at + 2] = 255;
      data[at + 3] = Math.round(255 * (1 - r) ** 2 * (1 + 2 * r));
    }
  }
  const texture = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

// ------------------------------------------------------------------ geometry

/** A grid of points (rows[j][i]) as loose triangles; `flip` turns the faces over. */
function grid(rows: readonly (readonly V3[])[], flip = false): THREE.BufferGeometry {
  const out: number[] = [];
  for (let j = 0; j < rows.length - 1; j += 1) {
    const r0 = rows[j]!;
    const r1 = rows[j + 1]!;
    for (let i = 0; i < r0.length - 1; i += 1) {
      const a = r0[i]!;
      const b = r0[i + 1]!;
      const c = r1[i]!;
      const d = r1[i + 1]!;
      if (flip) out.push(...a, ...c, ...b, ...b, ...c, ...d);
      else out.push(...a, ...b, ...c, ...b, ...d, ...c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  return g;
}

/** Smooth the normals across gentle bends only, and give every triangle its place in the livery. */
function painted(
  geometry: THREE.BufferGeometry,
  uvFor: (normal: THREE.Vector3, corners: readonly THREE.Vector3[], i: number) => Pt,
): THREE.BufferGeometry {
  const g = toCreasedNormals(geometry, 0.45);
  const position = g.getAttribute("position");
  const uv = new Float32Array(position.count * 2);
  const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  for (let t = 0; t < position.count; t += 3) {
    corners.forEach((c, i) => c.fromBufferAttribute(position, t + i));
    const normal = e1.subVectors(corners[1], corners[0]).cross(e2.subVectors(corners[2], corners[0])).normalize();
    for (let i = 0; i < 3; i += 1) {
      const [u, v] = uvFor(normal, corners, i);
      uv[(t + i) * 2] = u;
      uv[(t + i) * 2 + 1] = v;
    }
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}

/** Position and normal only, no index, so pieces merge cleanly. */
function plain(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (!g.hasAttribute("normal")) g.computeVertexNormals();
  for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal") g.deleteAttribute(name);
  g.clearGroups();
  return g;
}

const merged = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry => mergeGeometries(parts.map(plain));

function box(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y, z);
}

function swatched(geometry: THREE.BufferGeometry, swatch: Swatch): THREE.BufferGeometry {
  const g = plain(geometry);
  const uv = swatchUv(swatch);
  return painted(g, () => uv);
}

/** Bonnet, sides, boot and floor: right-hand sections mirrored to the left, joined along Z. */
function lowerBody(axles: readonly number[]): THREE.BufferGeometry {
  const zs = [NOSE, -1.88, -1.8, -1.7, -1.6, -1.0, -0.8, -0.3, 0.3, 0.8, 1.2, 1.8, 1.88, 1.9, 1.94, 1.95, TAIL];
  for (const a of axles) {
    const steps = 12;
    for (let i = 0; i <= steps; i += 1) zs.push(a - WELL_RADIUS * Math.cos((Math.PI * i) / steps));
    zs.push(a - WELL_RADIUS - 0.004, a + WELL_RADIUS + 0.004);
  }
  zs.sort((a, b) => a - b);
  const rings = zs.map((z): V3[] => {
    const hw = HALF_WIDTH(z);
    const top = TOP(z);
    const bottom = BOTTOM(z);
    const shoulder = top - 0.055;
    let well = bottom;
    for (const a of axles) {
      const d = z - a;
      if (Math.abs(d) <= WELL_RADIUS) well = Math.max(well, TYRE_RADIUS + Math.sqrt(WELL_RADIUS ** 2 - d * d));
    }
    const right: V3[] = [
      [0, bottom, z],
      [WELL_INNER, bottom, z],
      [WELL_INNER, well, z],
    ];
    for (const [share] of SIDE_PROFILE) {
      const y = Math.max(well, bottom + (shoulder - bottom) * share);
      right.push([hw * sideWidth((y - bottom) / (shoulder - bottom)), y, z]);
    }
    right.push([hw * 0.925, top - 0.018, z], [hw * 0.8, top - 0.004, z], [hw * 0.4, top + 0.008, z], [0, top + 0.012, z]);
    const left = right.slice(1, -1).reverse().map(([x, y]): V3 => [-x, y, z]);
    return [...right, ...left, right[0]!];
  });
  const ends = ([[rings[0]!, true], [rings[rings.length - 1]!, false]] as const).map(([ring, front]) => {
    const z = ring[0]![2];
    const centre = ring.map((): V3 => [0, 0.5, z]);
    return grid([ring, centre], front);
  });
  return painted(mergeGeometries([grid(rings), ...ends]), (n, corners, i) => {
    const p = corners[i]!;
    const inWell = corners.every((c) => Math.abs(c.x) <= WELL_INNER + 0.001) && Math.abs(n.x) > 0.7;
    if (n.y < -0.5 || inWell) return swatchUv("dark");
    if (Math.abs(n.z) > 0.8) {
      // Faces along the car in the middle of the body are the ends of the wheel wells.
      if (Math.abs(p.z) < 1.85) return swatchUv("dark");
      return n.z > 0 ? rearUv(p.x, p.y) : frontUv(p.x, p.y);
    }
    if (n.y > 0.6) return topUv(p.x, p.z);
    return sideUv(Math.sign(n.x), p.y, p.z);
  });
}

/**
 * The greenhouse: gently bowed screens and roof, flat raked sides. Returns the painted shell and
 * the glass, which lies a few millimetres proud of it.
 */
function cabin(): { shell: THREE.BufferGeometry; glass: THREE.BufferGeometry[] } {
  // Edge curves: u runs from the left (-1) to the right (+1).
  const edge = (half: number, y: number, z: number, crown: number, bow: number) => (u: number): V3 => {
    const k = 1 - u * u;
    return [half * u, y + crown * k, z + bow * k];
  };
  const base0 = edge(0.8, 0.88, -0.84, 0.02, -0.07);
  const roof0 = edge(0.61, 1.375, -0.2, 0.035, -0.05);
  const roof1 = edge(0.61, 1.375, 0.74, 0.035, 0.03);
  const base1 = edge(0.79, 0.94, 1.33, 0.02, 0.05);
  const mix = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  type Edge = (u: number) => V3;
  const patch = (a: Edge, b: Edge, u0: number, u1: number, t0: number, t1: number, cells: number, lift: V3): THREE.BufferGeometry =>
    grid(
      [t0, t1].map((t) =>
        Array.from({ length: cells + 1 }, (_, i) => {
          const p = mix(a(u0 + ((u1 - u0) * i) / cells), b(u0 + ((u1 - u0) * i) / cells), t);
          return [p[0] + lift[0], p[1] + lift[1], p[2] + lift[2]] as V3;
        }),
      ),
      true,
    );
  const none: V3 = [0, 0, 0];
  const shellParts = [
    patch(base0, roof0, -1, 1, 0, 1, 8, none),
    patch(roof0, roof1, -1, 1, 0, 1, 8, none),
    patch(roof1, base1, -1, 1, 0, 1, 8, none),
  ];
  const glass = [
    patch(base0, roof0, -0.91, 0.91, 0.05, 0.93, 8, [0, 0.005, -0.004]),
    patch(roof1, base1, -0.88, 0.88, 0.08, 0.86, 8, [0, 0.005, 0.004]),
  ];
  for (const s of [-1, 1]) {
    // The side as a flat quad: `a` along the car (0 front, 1 back), `h` up it.
    const at = (a: number, h: number, lift: number): V3 => {
      const p = mix(mix(base0(s), base1(s), a), mix(roof0(s), roof1(s), a), h);
      return [p[0] + s * lift, p[1] + lift * 0.4, p[2]];
    };
    const quad = (a0: number, a1: number, b0: number, b1: number, h0: number, h1: number, lift: number): THREE.BufferGeometry =>
      grid([[at(a0, h0, lift), at(a1, h0, lift)], [at(b0, h1, lift), at(b1, h1, lift)]], s > 0);
    shellParts.push(quad(0, 1, 0, 1, 0, 1, 0));
    // Front and rear door glass; the pillar between them stands nearly upright.
    glass.push(quad(0.1, 0.475, 0.1, 0.5, 0.12, 0.88, 0.005), quad(0.51, 0.86, 0.545, 0.9, 0.12, 0.88, 0.005));
  }
  const white = swatchUv("white");
  return { shell: painted(mergeGeometries(shellParts), () => white), glass };
}

/** One wheel: black tyre and a plain steel rim with dark holes, coloured per vertex. Outside is +X. */
function wheelGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (geometry: THREE.BufferGeometry, hex: number): void => {
    const g = plain(geometry);
    const c = new THREE.Color(hex);
    const count = g.getAttribute("position").count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) c.toArray(colors, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    parts.push(g);
  };
  const profile = [
    [0.2, -0.105],
    [0.285, -0.11],
    [TYRE_RADIUS, -0.08],
    [TYRE_RADIUS, 0.08],
    [0.285, 0.11],
    [0.2, 0.1],
  ].map(([r = 0, y = 0]) => new THREE.Vector2(r, y));
  add(new THREE.LatheGeometry(profile, 20), 0x1a1a1c);
  add(new THREE.CircleGeometry(0.205, 10).rotateX(Math.PI / 2).translate(0, -0.1, 0), 0x0c0d0f);
  add(new THREE.CircleGeometry(0.21, 20).rotateX(-Math.PI / 2).translate(0, 0.085, 0), 0x7d848c);
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const hole = new THREE.CircleGeometry(0.036, 8).rotateX(-Math.PI / 2);
    add(hole.translate(Math.cos(a) * 0.145, 0.089, Math.sin(a) * 0.145), 0x0c0d0f);
  }
  add(new THREE.CylinderGeometry(0.055, 0.075, 0.03, 10).translate(0, 0.1, 0), 0xc8ced4);
  return mergeGeometries(parts).rotateZ(-Math.PI / 2);
}

/** A bar between two points (the push bumper's tubes). */
function tube(a: V3, b: V3, r: number): THREE.BufferGeometry {
  const from = new THREE.Vector3(...a);
  const along = new THREE.Vector3(...b).sub(from);
  const g = new THREE.CylinderGeometry(r, r, along.length(), 6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.clone().normalize()));
  return g.translate(from.x + along.x / 2, from.y + along.y / 2, from.z + along.z / 2);
}

const BAR = { y: 1.5, z: 0.2, x: 0.33 } as const;
const HEADLAMP = { x: 0.62, y: 0.61 } as const;

/** Everything the cars have in common. */
interface Shared {
  readonly body: THREE.BufferGeometry;
  readonly trim: THREE.BufferGeometry;
  readonly glass: THREE.BufferGeometry;
  readonly lens: THREE.BufferGeometry;
  readonly brake: THREE.BufferGeometry;
  readonly red: THREE.BufferGeometry;
  readonly blue: THREE.BufferGeometry;
  readonly wheel: THREE.BufferGeometry;
  readonly ground: THREE.BufferGeometry;
  readonly livery: THREE.Texture | null;
  readonly spot: THREE.Texture;
  readonly trimMaterial: THREE.Material;
  readonly glassMaterial: THREE.Material;
  readonly wheelMaterial: THREE.Material;
  readonly shadowMaterial: THREE.Material;
}

function axlePositions(): readonly [number, number] {
  const v = GameConfig.vehicle;
  const rear = v.bodyLength / 2 - v.rearOverhang;
  return [rear - v.wheelbase, rear];
}

function buildShared(): Shared {
  const axles = axlePositions();
  const { shell, glass } = cabin();
  const body: THREE.BufferGeometry[] = [lowerBody(axles), shell];
  const trim: THREE.BufferGeometry[] = [];
  const lens: THREE.BufferGeometry[] = [];
  const brake: THREE.BufferGeometry[] = [];
  const red: THREE.BufferGeometry[] = [];
  const blue: THREE.BufferGeometry[] = [];

  // Nose: a wide black grille between square headlamps, amber corners, lower intake.
  trim.push(box(1.53, 0.155, 0.03, 0, HEADLAMP.y, NOSE - 0.005), box(1.1, 0.09, 0.03, 0, 0.36, NOSE - 0.005));
  for (const s of [-1, 1]) {
    lens.push(box(0.24, 0.11, 0.05, s * HEADLAMP.x, HEADLAMP.y, NOSE - 0.01));
    body.push(swatched(box(0.07, 0.11, 0.07, s * 0.8, HEADLAMP.y, NOSE + 0.03, s * -0.55), "amber"));
  }
  // Push bumper, out to exactly the front of the 4 m body.
  const front = -GameConfig.vehicle.bodyLength / 2 + 0.028;
  for (const s of [-1, 1]) {
    trim.push(box(0.055, 0.46, 0.055, s * 0.27, 0.51, front));
    trim.push(tube([s * 0.27, 0.7, front], [s * 0.5, 0.66, front], 0.024));
    trim.push(tube([s * 0.5, 0.66, front], [s * 0.5, 0.36, front], 0.024));
    trim.push(tube([s * 0.5, 0.36, front], [s * 0.27, 0.32, front], 0.024));
    trim.push(box(0.05, 0.05, 0.08, s * 0.27, 0.4, front + 0.05));
    // Strobes behind the bumper, on the grille, flash with the light bar.
    (s < 0 ? blue : red).push(box(0.12, 0.05, 0.03, s * 0.15, HEADLAMP.y, NOSE - 0.022));
  }
  trim.push(tube([-0.27, 0.7, front], [0.27, 0.7, front], 0.026), tube([-0.27, 0.49, front], [0.27, 0.49, front], 0.026));

  // Tail: tall square lamps at the corners, plate below the POLICE panel.
  for (const s of [-1, 1]) {
    brake.push(box(0.21, 0.19, 0.04, s * 0.635, 0.735, TAIL - 0.008));
    brake.push(box(0.07, 0.19, 0.05, s * 0.785, 0.735, TAIL - 0.03, s * 0.5));
    body.push(swatched(box(0.21, 0.045, 0.04, s * 0.635, 0.6, TAIL - 0.007), "amber"));
  }
  trim.push(box(1.36, 0.045, 0.03, 0, 0.42, TAIL + 0.012), box(0.5, 0.125, 0.012, 0, 0.525, TAIL + 0.003));
  const plate = (w: number, h: number, px: number): THREE.BufferGeometry => {
    const g = new THREE.PlaneGeometry(w, h).toNonIndexed();
    const uv = g.getAttribute("uv");
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, ...toUv(px + uv.getX(i) * 256, ROW.swatch + (1 - uv.getY(i)) * 64));
    return g;
  };
  body.push(plate(0.46, 0.1, 768).translate(0, 0.525, TAIL + 0.012));
  body.push(plate(0.42, 0.09, 512).rotateY(Math.PI).translate(0, 0.45, NOSE - 0.012));

  // Flanks: door mirrors and handles. Roof: the light bar's base and feet, and an aerial.
  for (const s of [-1, 1]) {
    trim.push(box(0.16, 0.11, 0.08, s * 0.91, 0.985, -0.5), box(0.12, 0.03, 0.05, s * 0.83, 0.93, -0.5));
    for (const z of [0.02, 0.78]) trim.push(box(0.02, 0.028, 0.15, s * 0.932, 0.83, z));
    trim.push(box(0.06, 0.07, 0.16, s * 0.42, 1.42, BAR.z));
    (s < 0 ? blue : red).push(box(0.48, 0.095, 0.24, s * BAR.x, BAR.y + 0.01, BAR.z));
  }
  trim.push(box(1.18, 0.035, 0.29, 0, BAR.y - 0.055, BAR.z), box(0.17, 0.09, 0.22, 0, BAR.y + 0.005, BAR.z));
  trim.push(tube([0.3, 1.38, 0.62], [0.3, 1.66, 0.74], 0.006));

  const spot = spotTexture();
  const livery = liveryTexture(axles);
  return {
    body: mergeGeometries(body),
    trim: merged(trim),
    glass: merged(glass),
    lens: merged(lens),
    brake: merged(brake),
    red: merged(red),
    blue: merged(blue),
    wheel: wheelGeometry(),
    ground: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    livery,
    spot,
    trimMaterial: new THREE.MeshPhongMaterial({ color: COLORS.trim, specular: 0x333333, shininess: 30 }),
    glassMaterial: new THREE.MeshPhongMaterial({ color: COLORS.glass, specular: 0xaabbcc, shininess: 120 }),
    wheelMaterial: new THREE.MeshLambertMaterial({ vertexColors: true }),
    shadowMaterial: groundMaterial(spot, { color: 0x000000, opacity: 0.55 }),
  };
}

function groundMaterial(map: THREE.Texture, more: THREE.MeshBasicMaterialParameters): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    map,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    ...more,
  });
}

let shared: Shared | null = null;
let users = 0;

function acquire(): Shared {
  shared ??= buildShared();
  users += 1;
  return shared;
}

function release(): void {
  users -= 1;
  if (users > 0 || !shared) return;
  for (const part of Object.values(shared) as (THREE.BufferGeometry | THREE.Texture | THREE.Material | null)[]) part?.dispose();
  shared = null;
}

// ------------------------------------------------------------------ light bar

/** One lamp's double flash: lit twice in the first half of its cycle, dark in the second. */
export function doubleFlash(phase: number): boolean {
  const p = phase - Math.floor(phase);
  return p < 0.13 || (p >= 0.22 && p < 0.35);
}

/** Length of a full red and blue cycle, seconds. */
const FLASH_CYCLE = 0.86;
/** How far the next car is ahead in the cycle: it is never blue, or red, at the same time as the first. */
const FLASH_OFFSET = 0.61;
const SMOKE_PUFFS = 7;
const SMOKE_LIFE = 2.4;

interface Puff {
  readonly sprite: THREE.Sprite;
  readonly material: THREE.SpriteMaterial;
  age: number;
  driftX: number;
  driftZ: number;
}

export class PoliceCarModel {
  /** Root of the car, already in the scene and posed by `update`. Do not parent it to anything else. */
  readonly group = new THREE.Group();

  private readonly shared = acquire();
  private readonly body: THREE.MeshPhongMaterial;
  private readonly lens = new THREE.MeshBasicMaterial({ color: COLORS.lensDay });
  private readonly brake = new THREE.MeshBasicMaterial({ color: COLORS.brakeOff });
  private readonly red = new THREE.MeshBasicMaterial({ color: COLORS.redOff, toneMapped: false });
  private readonly blue = new THREE.MeshBasicMaterial({ color: COLORS.blueOff, toneMapped: false });
  private readonly redGlow: THREE.Sprite;
  private readonly blueGlow: THREE.Sprite;
  private readonly headGlows: THREE.Sprite[] = [];
  private readonly pool: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly wheels: { readonly pivot: THREE.Group; readonly spin: THREE.Mesh; readonly front: boolean }[] = [];
  private readonly puffs: Puff[] = [];
  private spinAngle = 0;
  private steerAngle = 0;
  private sincePuff = 0;
  private nextPuff = 0;
  private shown = true;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly index: number,
  ) {
    const s = this.shared;
    this.group.name = `police-car-${index}`;
    this.group.rotation.order = "YXZ";
    this.body = new THREE.MeshPhongMaterial({ color: COLORS.body, map: s.livery, specular: 0x3c3c3c, shininess: 60 });

    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string, shadow: boolean): void => {
      const m = new THREE.Mesh(geometry, material);
      m.name = name;
      m.castShadow = shadow;
      this.group.add(m);
    };
    add(s.body, this.body, "police-body", true);
    add(s.trim, s.trimMaterial, "police-trim", true);
    add(s.glass, s.glassMaterial, "police-glass", false);
    add(s.lens, this.lens, "police-headlamps", false);
    add(s.brake, this.brake, "police-brake-lamps", false);
    add(s.red, this.red, "police-beacon-red", false);
    add(s.blue, this.blue, "police-beacon-blue", false);

    const v = GameConfig.vehicle;
    const track = v.bodyWidth - 0.32;
    axlePositions().forEach((z, i) => {
      for (const side of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set((side * track) / 2, TYRE_RADIUS, z);
        const spin = new THREE.Mesh(s.wheel, s.wheelMaterial);
        spin.name = "police-wheel";
        spin.castShadow = true;
        // Left wheels are mirrored so their rims face out too.
        spin.scale.x = side;
        pivot.add(spin);
        this.group.add(pivot);
        this.wheels.push({ pivot, spin, front: i === 0 });
      }
    });

    const shadow = new THREE.Mesh(s.ground, s.shadowMaterial);
    shadow.name = "police-shadow";
    shadow.scale.set(v.bodyWidth + 0.8, 1, v.bodyLength + 0.9);
    shadow.position.y = 0.05;
    shadow.renderOrder = 1;
    this.pool = new THREE.Mesh(s.ground, groundMaterial(s.spot, { blending: THREE.AdditiveBlending, opacity: 0 }));
    this.pool.name = "police-light-pool";
    this.pool.scale.set(9, 1, 9);
    this.pool.position.y = 0.06;
    this.pool.renderOrder = 2;
    this.pool.visible = false;
    this.group.add(shadow, this.pool);

    this.redGlow = this.glow(COLORS.redOn, BAR.x, BAR.y + 0.02, BAR.z);
    this.blueGlow = this.glow(COLORS.blueOn, -BAR.x, BAR.y + 0.02, BAR.z);
    for (const side of [-1, 1]) this.headGlows.push(this.glow(0xfff0cc, side * HEADLAMP.x, HEADLAMP.y, NOSE - 0.06));

    scene.add(this.group);
  }

  get visible(): boolean {
    return this.shown;
  }

  set visible(on: boolean) {
    this.shown = on;
    this.group.visible = on;
    if (!on) this.clearSmoke();
  }

  /**
   * Pose the car and run its lamps, wheels and smoke for one frame. `dt` is in seconds and `now`
   * is the frame time in milliseconds (the requestAnimationFrame timestamp).
   */
  update(dt: number, now: number, unit: PoliceUnitView, night: boolean): void {
    if (this.disposed) return;
    const step = Math.max(0, Math.min(dt, GameConfig.maxFrameTime));
    const { state, pose, input, wrecked } = unit;
    // The same as PlayerVehicle: heading 0 faces -Z and a positive heading turns right.
    this.group.position.set(state.x, pose.height, state.z);
    this.group.rotation.set(pose.pitch, -state.heading, pose.roll);

    const v = GameConfig.vehicle;
    this.spinAngle = (this.spinAngle - (state.speed / TYRE_RADIUS) * step) % (Math.PI * 2);
    const wanted = (input.steer * v.maxSteerAngle) / (1 + Math.abs(state.speed) * v.steerSpeedFalloff);
    this.steerAngle += (wanted - this.steerAngle) * (1 - Math.exp(-step * 12));
    for (const w of this.wheels) {
      w.spin.rotation.x = this.spinAngle;
      w.pivot.rotation.y = w.front ? -this.steerAngle : 0;
    }

    this.body.color.setHex(wrecked ? COLORS.bodyWrecked : COLORS.body);
    this.lens.color.setHex(wrecked ? COLORS.lensWrecked : night ? COLORS.lensNight : COLORS.lensDay);
    // The brake pedal also reverses the car; the lamps are for slowing down.
    const braking = input.brake > 0.05 && state.speed > -0.5;
    this.brake.color.setHex(
      wrecked ? COLORS.brakeWrecked : braking ? COLORS.brakeOn : night ? COLORS.brakeTail : COLORS.brakeOff,
    );
    this.flash(now / 1000, wrecked, night);
    this.smoke(step, wrecked && this.shown);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.group);
    for (const p of this.puffs) {
      this.scene.remove(p.sprite);
      p.material.dispose();
    }
    this.puffs.length = 0;
    for (const s of [this.redGlow, this.blueGlow, ...this.headGlows]) s.material.dispose();
    for (const m of [this.body, this.lens, this.brake, this.red, this.blue, this.pool.material]) m.dispose();
    release();
  }

  private glow(color: number, x: number, y: number, z: number): THREE.Sprite {
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.shared.spot,
        color,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    sprite.name = "police-glow";
    sprite.position.set(x, y, z);
    sprite.renderOrder = 3;
    sprite.visible = false;
    this.group.add(sprite);
    return sprite;
  }

  private flash(seconds: number, wrecked: boolean, night: boolean): void {
    const phase = seconds / FLASH_CYCLE + FLASH_OFFSET * this.index;
    const blueOn = !wrecked && doubleFlash(phase);
    const redOn = !wrecked && doubleFlash(phase + 0.5);
    this.red.color.setHex(wrecked ? COLORS.beaconWrecked : redOn ? COLORS.redOn : COLORS.redOff);
    this.blue.color.setHex(wrecked ? COLORS.beaconWrecked : blueOn ? COLORS.blueOn : COLORS.blueOff);
    const size = night ? 2.6 : 1.7;
    // Added to a bright sky, red and blue both wash out to white, so by day the halo covers what is
    // behind it instead. Only the blend state changes, not the shader.
    for (const g of [this.redGlow, this.blueGlow]) {
      g.material.blending = night ? THREE.AdditiveBlending : THREE.NormalBlending;
      g.material.opacity = night ? 0.9 : 0.8;
    }
    this.redGlow.visible = redOn;
    this.blueGlow.visible = blueOn;
    this.redGlow.scale.set(size, size, 1);
    this.blueGlow.scale.set(size, size, 1);
    this.pool.visible = night && (redOn || blueOn);
    this.pool.material.opacity = 0.4;
    this.pool.material.color.setHex(redOn ? COLORS.redOn : COLORS.blueOn);
    for (const g of this.headGlows) {
      g.visible = night && !wrecked;
      g.scale.set(0.8, 0.8, 1);
    }
  }

  /** Light grey puffs from the bonnet of a wrecked car. They stay in the world, not on the car. */
  private smoke(step: number, on: boolean): void {
    if (on) {
      this.sincePuff += step;
      if (this.sincePuff >= SMOKE_LIFE / SMOKE_PUFFS) {
        this.sincePuff = 0;
        this.startPuff();
      }
    }
    for (const p of this.puffs) {
      if (!p.sprite.visible) continue;
      p.age += step;
      const k = p.age / SMOKE_LIFE;
      if (k >= 1) {
        p.sprite.visible = false;
        continue;
      }
      p.sprite.position.x += p.driftX * step;
      p.sprite.position.y += (1.1 - 0.5 * k) * step;
      p.sprite.position.z += p.driftZ * step;
      const size = 0.5 + 1.5 * k;
      p.sprite.scale.set(size, size, 1);
      p.material.opacity = 0.5 * Math.min(1, k * 8) * (1 - k);
    }
  }

  private startPuff(): void {
    let puff = this.puffs[this.nextPuff];
    if (!puff) {
      const material = new THREE.SpriteMaterial({ map: this.shared.spot, color: 0x8b8d90, transparent: true, depthWrite: false });
      const sprite = new THREE.Sprite(material);
      sprite.name = "police-smoke";
      sprite.renderOrder = 4;
      this.scene.add(sprite);
      puff = { sprite, material, age: 0, driftX: 0, driftZ: 0 };
      this.puffs.push(puff);
    }
    this.nextPuff = (this.nextPuff + 1) % SMOKE_PUFFS;
    this.group.updateMatrixWorld();
    puff.sprite.position.set((Math.random() - 0.5) * 0.7, 0.9, -1.35 + (Math.random() - 0.5) * 0.4).applyMatrix4(this.group.matrixWorld);
    puff.age = 0;
    puff.driftX = 0.25 + (Math.random() - 0.5) * 0.4;
    puff.driftZ = (Math.random() - 0.5) * 0.4;
    puff.material.opacity = 0;
    puff.sprite.visible = true;
  }

  private clearSmoke(): void {
    for (const p of this.puffs) p.sprite.visible = false;
    this.sincePuff = 0;
  }
}
