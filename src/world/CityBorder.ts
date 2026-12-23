import * as THREE from "three";
import type { Collider } from "../physics/Collision";
import { BLOCK, blockOf, CURB_HEIGHT, ROAD_HALF_WIDTH } from "./CityLayout";
import { blockInCity, BORDER_VERGE, CITY_HALF_BLOCKS, RING_X, RING_Z, WALL_X, WALL_Z } from "./CityLimits";
import { GeometryBuilder, type Surface } from "./GeometryBuilder";
import { GRASS_TILE } from "./Ground";
import { between, pick, seededRandom } from "./Random";
import { type TreeKind, TREES, treeSize } from "./StreetFurniture";

/**
 * The edge of the city, outside the ring road: a kerb and a narrow grass verge, a concrete wall
 * with a red and white band and a tall fence on it, a "CITY LIMIT" sign where each street ends,
 * and beyond it quiet grassland with trees that rises gently into the haze.
 *
 * It is made of two pieces, repeated: a straight one, one block long, and a corner. Each part of
 * a piece is one instanced mesh, so the whole border costs a few draw calls however much of it is
 * in view. Only pieces near the car are placed, and their places change only when the car moves
 * into another block, far out in the fog.
 *
 * A piece's own frame: the origin on the middle line of the ring road, +X along the wall and -Z
 * out of the city (the north side as it stands; the others are quarter turns of it). `d` below is
 * the distance out from the middle line, so z = -d.
 */

/** Pieces further than this from the car (along either axis) are not placed: well past the fog. */
const REACH = 6.5 * BLOCK;
/** How deep the solid behind the wall's face is, so nothing can pass through it at any speed. */
const SOLID_DEPTH = 100;

/** Distances out from the ring road's middle line: the kerb stone, then the wall and its fence. */
const KERB_IN = ROAD_HALF_WIDTH;
const KERB_OUT = KERB_IN + 0.35;
const TOE = BORDER_VERGE;
const FACE = TOE + 0.1;
const BACK = FACE + 0.5;
const FENCE = FACE + 0.25;
/** Heights above the verge: the wall's foot, the painted band, the top of the wall and of the fence. */
const TOE_HEIGHT = 0.3;
const BAND: readonly [number, number] = [0.45, 1.4];
const WALL_HEIGHT = 1.6;
const FENCE_HEIGHT = 4.4;
const POST_SPACING = 5;
const LAMP_SPACING = 20;
/** The sign over the end of each street, and the arrow boards on the wall under it. */
const SIGN = { width: 7, bottom: 2.05, height: 2.1 } as const;
const ARROWS_WIDTH = 3.6;

/** The grassland: rows of its grid (distance out), and how it rises. */
const ROWS: readonly number[] = [KERB_OUT, 30, 60, 90, 125, 165, 210, 260, 330, 430, 640];
const COLUMNS = 8;
const RISE = { from: 30, to: 280, height: 13 } as const;

const CONCRETE = 0xd6d0c2;
const COPING = 0xc9372c;
const STEEL = 0x66717a;
const KERB = 0xdccbb0;
const MEADOW = [0x6fbf45, 0x78c44a, 0x69b840, 0x82c750] as const;
const MEADOW_TREES: readonly TreeKind[] = ["oak", "oak", "pine", "pine", "birch", "poplar"];

/** Rectangles of the sign texture: left, top, width and height in pixels. */
const ATLAS_WIDTH = 1024;
const ATLAS_HEIGHT = 512;
type Rect = readonly [number, number, number, number];
const SIGN_RECT: Rect = [0, 0, 1024, 307];
/** Arrows pointing left. */
const ARROW_RECT: Rect = [8, 330, 480, 128];
/** One red and one white stripe, repeating sideways. */
const STRIPE_RECT: Rect = [552, 330, 256, 122];
const LAMP_RECT: Rect = [900, 350, 40, 40];
/** Length of wall one stripe rectangle covers, in metres. */
const STRIPE_LENGTH = 2;

/**
 * The border wall as solid boxes in world metres, one per side, with their inner faces at WALL_X
 * and WALL_Z. Each is one long box that runs past the corners, so there are no joints to slip
 * through, and it is deep enough that a car is always pushed back into the city.
 */
const WALLS: readonly { readonly near: (bi: number, bj: number) => boolean; readonly collider: Collider }[] = [
  // A side is listed for every block that touches the ring road there, and the blocks next to those.
  { near: (_, bj) => bj <= 2 - CITY_HALF_BLOCKS, collider: wallBox(-Infinity, Infinity, -Infinity, -WALL_Z) },
  { near: (_, bj) => bj >= CITY_HALF_BLOCKS - 2, collider: wallBox(-Infinity, Infinity, WALL_Z, Infinity) },
  { near: (bi) => bi <= 1 - CITY_HALF_BLOCKS, collider: wallBox(-Infinity, -WALL_X, -Infinity, Infinity) },
  { near: (bi) => bi >= CITY_HALF_BLOCKS - 2, collider: wallBox(WALL_X, Infinity, -Infinity, Infinity) },
];

function wallBox(minX: number, maxX: number, minZ: number, maxZ: number): Collider {
  const x = WALL_X + SOLID_DEPTH;
  const z = WALL_Z + SOLID_DEPTH;
  return {
    kind: "box",
    minX: Math.max(minX, -x),
    maxX: Math.min(maxX, x),
    minZ: Math.max(minZ, -z),
    maxZ: Math.min(maxZ, z),
    what: "building",
  };
}

/** The border walls that something in block (bi, bj) could reach. */
export function borderColliders(bi: number, bj: number): Collider[] {
  return WALLS.filter((wall) => wall.near(bi, bj)).map((wall) => wall.collider);
}

/** Collects textured rectangles for one mesh. */
class QuadList {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly uv: number[] = [];
  private readonly color: number[] = [];

  /** Corners counter-clockwise from the bottom left, with the texture's left, bottom, right and top. */
  quad(corners: readonly THREE.Vector3[], uv: readonly [number, number, number, number], tint?: THREE.Color): void {
    const [bl, br, tr, tl] = corners as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
    const [u0, v0, u1, v1] = uv;
    this.tri([bl, br, tr], [u0, v0, u1, v0, u1, v1], tint);
    this.tri([bl, tr, tl], [u0, v0, u1, v1, u0, v1], tint);
  }

  toGeometry(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.color.length > 0) geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.color, 3));
    return geometry;
  }

  private tri(points: readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3], uv: readonly number[], tint?: THREE.Color): void {
    const [a, b, c] = points;
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    for (const p of points) {
      this.position.push(p.x, p.y, p.z);
      this.normal.push(n.x, n.y, n.z);
      if (tint) this.color.push(tint.r, tint.g, tint.b);
    }
    this.uv.push(...uv);
  }
}

/** One stretch of wall: where it starts and ends along itself, and which way it faces. */
interface Run {
  readonly from: number;
  readonly to: number;
  /** Turn about the vertical axis: 0 for a wall on the north side, -π/2 for one on the east side. */
  readonly rotY: number;
}

interface PieceParts {
  readonly builder: GeometryBuilder;
  readonly field: QuadList;
  readonly fence: QuadList;
  readonly signs: QuadList;
}

function newParts(): PieceParts {
  const builder = new GeometryBuilder();
  builder.collide = false;
  return { builder, field: new QuadList(), fence: new QuadList(), signs: new QuadList() };
}

/** Texture coordinates of part of an atlas rectangle, from `t0` to `t1` of its width. */
function atlasUv([x, y, w, h]: Rect, t0 = 0, t1 = 1): [number, number, number, number] {
  return [
    (x + w * t0) / ATLAS_WIDTH,
    1 - (y + h) / ATLAS_HEIGHT,
    (x + w * t1) / ATLAS_WIDTH,
    1 - y / ATLAS_HEIGHT,
  ];
}

/** An upright rectangle facing the city, `d` out from the ring road's middle line. */
function upright(run: Run, a0: number, a1: number, y0: number, y1: number, d: number): THREE.Vector3[] {
  const cos = Math.cos(run.rotY);
  const sin = Math.sin(run.rotY);
  return (
    [
      [a0, y0],
      [a1, y0],
      [a1, y1],
      [a0, y1],
    ] as const
  ).map(([a, y]) => new THREE.Vector3(a * cos - d * sin, CURB_HEIGHT + y, -a * sin - d * cos));
}

/** The wall itself along a run: concrete with a painted band, and the fence and its lamps on top. */
function buildWall(parts: PieceParts, run: Run): void {
  const { builder: b, fence, signs } = parts;
  const length = run.to - run.from;
  const middle = (run.from + run.to) / 2;
  b.place(0, CURB_HEIGHT, 0, run.rotY);
  const slab = (d0: number, d1: number, y0: number, y1: number, hex: number): void =>
    b.box(middle, y0, -(d0 + d1) / 2, length, y1 - y0, d1 - d0, hex);
  slab(TOE, BACK + 0.1, 0, TOE_HEIGHT, CONCRETE);
  slab(FACE, BACK, TOE_HEIGHT, WALL_HEIGHT, CONCRETE);
  slab(FACE - 0.04, BACK + 0.04, WALL_HEIGHT, WALL_HEIGHT + 0.12, COPING);
  // Two rails, and a post every few metres. A run's far end is the next run's first post.
  for (const y of [WALL_HEIGHT + 1.35, FENCE_HEIGHT - 0.06]) slab(FENCE - 0.03, FENCE + 0.03, y, y + 0.06, STEEL);
  const firstPost = Math.ceil(run.from / POST_SPACING) * POST_SPACING;
  for (let a = firstPost; a < run.to - 1e-6; a += POST_SPACING) {
    b.box(a, WALL_HEIGHT, -FENCE, 0.12, FENCE_HEIGHT - WALL_HEIGHT + 0.1, 0.12, STEEL);
    if (Math.abs(a % LAMP_SPACING) < 1e-6) {
      // A red lamp on the post: the four sides of a small box.
      const uv = atlasUv(LAMP_RECT);
      const r = 0.13;
      const [y0, y1] = [FENCE_HEIGHT + 0.1, FENCE_HEIGHT + 0.38];
      signs.quad(upright(run, a - r, a + r, y0, y1, FENCE - r), uv);
      signs.quad(upright({ ...run, rotY: run.rotY + Math.PI }, -a - r, -a + r, y0, y1, -FENCE - r), uv);
      signs.quad(upright({ ...run, rotY: run.rotY + Math.PI / 2 }, FENCE - r, FENCE + r, y0, y1, -a - r), uv);
      signs.quad(upright({ ...run, rotY: run.rotY - Math.PI / 2 }, -FENCE - r, -FENCE + r, y0, y1, a - r), uv);
    }
  }
  const mesh: [number, number, number, number] = [
    run.from / FENCE_TILE,
    WALL_HEIGHT / FENCE_TILE,
    run.to / FENCE_TILE,
    FENCE_HEIGHT / FENCE_TILE,
  ];
  fence.quad(upright(run, run.from, run.to, WALL_HEIGHT + 0.12, FENCE_HEIGHT, FENCE), mesh);
  // The painted band, one pair of stripes at a time.
  for (let a = Math.floor(run.from / STRIPE_LENGTH) * STRIPE_LENGTH; a < run.to; a += STRIPE_LENGTH) {
    const a0 = Math.max(a, run.from);
    const a1 = Math.min(a + STRIPE_LENGTH, run.to);
    if (a1 - a0 < 1e-6) continue;
    const uv = atlasUv(STRIPE_RECT, (a0 - a) / STRIPE_LENGTH, (a1 - a) / STRIPE_LENGTH);
    signs.quad(upright(run, a0, a1, BAND[0], BAND[1], FACE - 0.02), uv);
  }
}

/**
 * Half of the sign over a street's end at `a` (the street's middle line). Every piece ends in the
 * middle of a street, so it carries the left half of the sign at one end and the right half at the
 * other, and neighbours complete each other.
 */
function buildSignHalf(parts: PieceParts, run: Run, a: number, half: "left" | "right"): void {
  const { builder: b, signs } = parts;
  const side = half === "left" ? -1 : 1;
  const w = SIGN.width / 2;
  const a0 = half === "left" ? a - w : a;
  const top = SIGN.bottom + SIGN.height;
  b.place(0, CURB_HEIGHT, 0, run.rotY);
  b.box(a0 + w / 2, SIGN.bottom, -(FACE + 0.08), w, SIGN.height, 0.08, STEEL);
  b.box(a + side * (w - 0.8), WALL_HEIGHT, -(FACE + 0.19), 0.16, top - WALL_HEIGHT, 0.14, STEEL);
  const uv = atlasUv(SIGN_RECT, half === "left" ? 0 : 0.5, half === "left" ? 0.5 : 1);
  signs.quad(upright(run, a0, a0 + w, SIGN.bottom, top, FACE + 0.02), uv);
}

/** An arrow board on the wall beside a street's end at `a`, pointing away from it along the ring road. */
function buildArrows(parts: PieceParts, run: Run, a: number, towards: "left" | "right"): void {
  const [u0, v0, u1, v1] = atlasUv(ARROW_RECT);
  const a0 = towards === "left" ? a - ARROWS_WIDTH : a;
  const corners = upright(run, a0, a0 + ARROWS_WIDTH, BAND[0], BAND[1], FACE - 0.05);
  parts.signs.quad(corners, towards === "left" ? [u0, v0, u1, v1] : [u1, v0, u0, v1]);
}

/** Height of the grassland `d` metres out: level near the wall, then a gentle rise. */
function meadowHeight(d: number): number {
  const t = Math.min(1, Math.max(0, (d - RISE.from) / (RISE.to - RISE.from)));
  return CURB_HEIGHT + RISE.height * t * t * (3 - 2 * t);
}

/** One cell of grass between two opposite corners, given as (x, distance out along -Z). */
function buildMeadowCell(
  field: QuadList,
  random: () => number,
  [x0, x1]: readonly [number, number],
  [n0, n1]: readonly [number, number],
  height: (x: number, n: number) => number,
): void {
  const tint = new THREE.Color(pick(random, MEADOW)).multiplyScalar(between(random, 0.94, 1.06));
  const at = (x: number, n: number): THREE.Vector3 => new THREE.Vector3(x, height(x, n), -n);
  const uv = [x0 / GRASS_TILE, n0 / GRASS_TILE, x1 / GRASS_TILE, n1 / GRASS_TILE] as const;
  field.quad([at(x0, n0), at(x1, n0), at(x1, n1), at(x0, n1)], uv, tint);
}

/** A straight piece: one block of the wall and the land behind it. */
function straightPiece(): PieceParts {
  const parts = newParts();
  const half = BLOCK / 2;
  const run: Run = { from: -half, to: half, rotY: 0 };
  parts.builder.place(0, 0, 0, 0);
  parts.builder.box(0, 0, -(KERB_IN + KERB_OUT) / 2, BLOCK, CURB_HEIGHT, KERB_OUT - KERB_IN, KERB);
  buildWall(parts, run);
  buildSignHalf(parts, run, half, "left");
  buildSignHalf(parts, run, -half, "right");
  buildArrows(parts, run, half, "left");
  buildArrows(parts, run, -half, "right");

  const random = seededRandom(0xb02de2);
  // Rolls along the wall too, but not at the piece's ends, where it meets its neighbours.
  const height = (x: number, n: number): number => {
    const base = meadowHeight(n);
    return base + (base - CURB_HEIGHT) * 0.35 * Math.sin((x / BLOCK) * Math.PI * 2) * Math.sin(n / 45);
  };
  const width = BLOCK / COLUMNS;
  for (let row = 0; row + 1 < ROWS.length; row += 1) {
    for (let k = 0; k < COLUMNS; k += 1) {
      const x = -half + k * width;
      buildMeadowCell(parts.field, random, [x, x + width], [ROWS[row] as number, ROWS[row + 1] as number], height);
    }
  }
  for (let i = 0; i < 13; i += 1) {
    const x = ((i + between(random, 0.15, 0.85)) / 13 - 0.5) * BLOCK;
    plantTree(parts.builder, random, x, between(random, 16, 130), height);
  }
  return parts;
}

/** The corner piece: the outer corner of the ring road, both walls meeting, and the land beyond (north-east as built). */
function cornerPiece(): PieceParts {
  const parts = newParts();
  const b = parts.builder;
  const kerb = KERB_OUT - KERB_IN;
  b.place(0, 0, 0, 0);
  b.box(KERB_OUT / 2, 0, -(KERB_IN + kerb / 2), KERB_OUT, CURB_HEIGHT, kerb, KERB);
  b.box(KERB_IN + kerb / 2, 0, -KERB_IN / 2, kerb, CURB_HEIGHT, KERB_IN, KERB);
  // The north wall runs through to the outside of the corner; the east wall ends against it.
  const north: Run = { from: 0, to: BACK, rotY: 0 };
  const east: Run = { from: -FACE, to: 0, rotY: -Math.PI / 2 };
  buildWall(parts, north);
  buildWall(parts, east);
  // A pillar where they meet, over both ends.
  const pillar = BACK + 0.1 - TOE;
  b.place(0, CURB_HEIGHT, 0, 0);
  b.box(TOE + pillar / 2, 0, -(TOE + pillar / 2), pillar, FENCE_HEIGHT + 0.25, pillar, CONCRETE);
  b.box(TOE + pillar / 2, FENCE_HEIGHT + 0.25, -(TOE + pillar / 2), pillar + 0.1, 0.14, pillar + 0.1, COPING);
  buildSignHalf(parts, north, 0, "right");
  buildSignHalf(parts, east, 0, "left");

  const random = seededRandom(0xc02e4);
  const height = (x: number, n: number): number => meadowHeight(Math.hypot(x, n));
  const lines = [0, ...ROWS];
  for (let i = 0; i + 1 < lines.length; i += 1) {
    for (let j = 0; j + 1 < lines.length; j += 1) {
      if (i === 0 && j === 0) continue; // the road itself
      const x: [number, number] = [lines[i] as number, lines[i + 1] as number];
      buildMeadowCell(parts.field, random, x, [lines[j] as number, lines[j + 1] as number], height);
    }
  }
  for (let i = 0; i < 18; i += 1) {
    const angle = between(random, 0, Math.PI / 2);
    const d = between(random, 20, 130);
    const [x, n] = [Math.sin(angle) * d, Math.cos(angle) * d];
    // Clear of both walls.
    if (Math.max(x, n) < BACK + 5) continue;
    plantTree(b, random, x, n, height);
  }
  return parts;
}

function plantTree(b: GeometryBuilder, random: () => number, x: number, n: number, height: (x: number, n: number) => number): void {
  const kind = pick(random, MEADOW_TREES);
  b.shade = between(random, 0.88, 1.08);
  // Sunk a little: the ground is straight between the rows of its grid.
  const place = { x, y: height(x, n) - 0.4, z: -n, rotY: random() * Math.PI * 2, size: treeSize(random, kind) * 1.35 };
  TREES[kind].build(b, place);
  b.shade = 1;
}

/** Side of one tile of fence mesh, in metres (two diamonds across). It fits a block a whole number of times. */
const FENCE_TILE = 0.4;

/** Chain-link mesh: thin crossing diagonal wires, clear between them. Works without a browser. */
function fenceTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const cell = size / 2;
      const off = Math.min((x + y) % cell, cell - ((x + y) % cell), (x - y + size) % cell, cell - ((x - y + size) % cell));
      const i = (y * size + x) * 4;
      data[i] = 176;
      data[i + 1] = 186;
      data[i + 2] = 192;
      data[i + 3] = off < 2.5 ? 235 : 0;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  // Far away the wires blur into an even, faint haze instead of flickering.
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** The signs, arrows, stripes and lamp colour in one picture. Null without a browser. */
function signTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_WIDTH;
  canvas.height = ATLAS_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const red = "#d3271f";
  const white = "#f7f4ec";
  ctx.fillStyle = red;
  ctx.fillRect(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);

  // The sign: white with a red frame.
  const [, , sw, sh] = SIGN_RECT;
  ctx.fillStyle = white;
  ctx.beginPath();
  ctx.roundRect(20, 20, sw - 40, sh - 40, 26);
  ctx.fill();
  ctx.fillStyle = "#1c2126";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "900 158px 'Arial Black', Arial, sans-serif";
  ctx.fillText("CITY LIMIT", sw / 2, 114, sw - 110);
  ctx.fillStyle = red;
  ctx.font = "bold 80px Arial, sans-serif";
  ctx.fillText("NO EXIT", sw / 2, 230, sw - 140);

  // White arrowheads on red, pointing left.
  const [ax, ay, aw, ah] = ARROW_RECT;
  ctx.fillStyle = white;
  const step = aw / 4;
  for (let i = 0; i < 4; i += 1) {
    const x = ax + i * step + 14;
    ctx.beginPath();
    ctx.moveTo(x, ay + ah / 2);
    ctx.lineTo(x + 56, ay + 10);
    ctx.lineTo(x + 96, ay + 10);
    ctx.lineTo(x + 40, ay + ah / 2);
    ctx.lineTo(x + 96, ay + ah - 10);
    ctx.lineTo(x + 56, ay + ah - 10);
    ctx.closePath();
    ctx.fill();
  }

  // Slanting stripes, drawn a little past the rectangle so its edges do not blur into red.
  const [tx, ty, tw, th] = STRIPE_RECT;
  ctx.save();
  ctx.beginPath();
  ctx.rect(tx - 16, ty - 16, tw + 32, th + 32);
  ctx.clip();
  const lean = 60;
  for (let i = -2; i <= 2; i += 1) {
    const x = tx + i * tw;
    const slope = lean / th;
    ctx.beginPath();
    ctx.moveTo(x - 16 * slope, ty + th + 16);
    ctx.lineTo(x + tw / 2 - 16 * slope, ty + th + 16);
    ctx.lineTo(x + tw / 2 + lean + 16 * slope, ty - 16);
    ctx.lineTo(x + lean + 16 * slope, ty - 16);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  const [lx, ly, lw, lh] = LAMP_RECT;
  ctx.fillStyle = "#ff3a22";
  ctx.fillRect(lx - 16, ly - 16, lw + 32, lh + 32);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** The signs shine a little at night, like reflective paint in the light of the city. */
const SIGN_GLOW = { day: 0.06, night: 0.5 } as const;

/** Where one piece stands: the world position of its origin, and its turn in quarter turns. */
interface PlacedPiece {
  readonly x: number;
  readonly z: number;
  readonly quarter: number;
}

/** The border pieces near a point. Straight ones are centred between streets, corners on the ring road's corners. */
export function borderPieces(x: number, z: number): { straight: PlacedPiece[]; corners: PlacedPiece[] } {
  const straight: PlacedPiece[] = [];
  const corners: PlacedPiece[] = [];
  const near = (px: number, pz: number): boolean => Math.abs(px - x) <= REACH && Math.abs(pz - z) <= REACH;
  const { bi, bj } = blockOf(x, z);
  const span = Math.ceil(REACH / BLOCK) + 1;
  // Quarter turns: 0 north (-Z), 1 west (-X), 2 south (+Z), 3 east (+X).
  for (const side of [-1, 1]) {
    for (let k = bi - span; k <= bi + span; k += 1) {
      const px = (k + 0.5) * BLOCK;
      if (blockInCity(k, 0) && near(px, side * RING_Z)) straight.push({ x: px, z: side * RING_Z, quarter: 1 + side });
    }
    for (let k = bj - span; k <= bj + span; k += 1) {
      if (blockInCity(0, k) && near(side * RING_X, k * BLOCK)) {
        straight.push({ x: side * RING_X, z: k * BLOCK, quarter: 2 + side });
      }
    }
  }
  // The corner is built for the north-east; each quarter turn takes it one corner on, anticlockwise.
  for (const [sx, sz, quarter] of [
    [1, -1, 0],
    [-1, -1, 1],
    [-1, 1, 2],
    [1, 1, 3],
  ] as const) {
    if (near(sx * RING_X, sz * RING_Z)) corners.push({ x: sx * RING_X, z: sz * RING_Z, quarter });
  }
  return { straight, corners };
}

/** cos and sin of whole quarter turns, exact. */
const QUARTER_COS = [1, 0, -1, 0] as const;
const QUARTER_SIN = [0, 1, 0, -1] as const;

/** Most pieces placed at once: in a very small city all four sides can be in reach. */
const MAX_STRAIGHT = 4 * (Math.ceil((2 * REACH) / BLOCK) + 1);

export class CityBorder {
  readonly group = new THREE.Group();
  private readonly straight: THREE.InstancedMesh[];
  private readonly corners: THREE.InstancedMesh[];
  private readonly signMaterial: THREE.MeshLambertMaterial;
  private centre: { bi: number; bj: number } | null = null;

  /** `materials` are the city's own; the border uses copies, which share their textures. */
  constructor(materials: Readonly<Record<Surface, THREE.Material>>) {
    this.group.name = "border";
    const map = signTexture();
    this.signMaterial = new THREE.MeshLambertMaterial({ map, emissiveMap: map, emissive: 0xffffff });
    const own = {
      plain: materials.plain.clone(),
      grass: materials.grass.clone(),
      leaf: materials.leaf.clone(),
      bark: materials.bark.clone(),
      signs: this.signMaterial,
      fence: new THREE.MeshLambertMaterial({
        map: fenceTexture(),
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    };
    const meshes = (parts: PieceParts, count: number): THREE.InstancedMesh[] => {
      const list: THREE.InstancedMesh[] = [];
      const add = (name: keyof typeof own, geometry: THREE.BufferGeometry | null, castShadow: boolean): void => {
        if (!geometry) return;
        const mesh = new THREE.InstancedMesh(geometry, own[name], count);
        mesh.name = `border-${name}`;
        mesh.castShadow = castShadow;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        list.push(mesh);
      };
      add("plain", parts.builder.toGeometry("plain"), true);
      add("signs", parts.signs.toGeometry(), false);
      add("grass", parts.field.toGeometry(), false);
      add("leaf", parts.builder.toGeometry("leaf"), true);
      add("bark", parts.builder.toGeometry("bark"), false);
      add("fence", parts.fence.toGeometry(), false);
      return list;
    };
    this.straight = meshes(straightPiece(), MAX_STRAIGHT);
    this.corners = meshes(cornerPiece(), 4);
    this.group.add(...this.straight, ...this.corners);
    this.setNight(false);
  }

  setNight(night: boolean): void {
    this.signMaterial.emissiveIntensity = night ? SIGN_GLOW.night : SIGN_GLOW.day;
  }

  /** Keep the border near the car built. Does nothing until the car enters another block. */
  update(carX: number, carZ: number): void {
    const { bi, bj } = blockOf(carX, carZ);
    if (this.centre?.bi === bi && this.centre.bj === bj) return;
    this.centre = { bi, bj };
    // The group stands at a whole block near the car and the pieces are placed from there, so
    // their numbers stay small and exact however far out the border is.
    const [ox, oz] = [bi * BLOCK, bj * BLOCK];
    this.group.position.set(ox, 0, oz);
    const pieces = borderPieces(ox, oz);
    placeAll(this.straight, pieces.straight, ox, oz);
    placeAll(this.corners, pieces.corners, ox, oz);
  }
}

function placeAll(meshes: readonly THREE.InstancedMesh[], pieces: readonly PlacedPiece[], ox: number, oz: number): void {
  const matrix = new THREE.Matrix4();
  for (const mesh of meshes) {
    mesh.visible = pieces.length > 0;
    mesh.count = pieces.length;
    pieces.forEach((piece, i) => {
      const c = QUARTER_COS[piece.quarter] as number;
      const s = QUARTER_SIN[piece.quarter] as number;
      matrix.set(c, 0, s, piece.x - ox, 0, 1, 0, 0, -s, 0, c, piece.z - oz, 0, 0, 0, 1);
      mesh.setMatrixAt(i, matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (pieces.length > 0) mesh.computeBoundingSphere();
  }
}
