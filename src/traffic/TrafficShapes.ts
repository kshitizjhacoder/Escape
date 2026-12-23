import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { TRAFFIC_DESIGNS } from "./TrafficDesigns";

/**
 * The shapes of the ten civilian cars: one merged geometry per design, coloured per vertex, with
 * a `aKind` number per vertex that tells the shader (TrafficModels.ts) what the surface is: paint,
 * glass, a lamp. Generic cars, no real make or badge. Car-local frame as everywhere else: the nose
 * points to -Z, +X is the car's right, +Y is up, the origin is the body's centre on the road.
 *
 * Every car is a hull (cross-sections joined along Z, with the wheel arches cut in) and a cabin
 * (two screens, a roof and two raked sides, the glass a few millimetres proud), plus its own
 * details. No textures: letters and chequers are small rectangles.
 */

/** What a surface is. The numbers are used in the shader. */
export const Kind = { matt: 0, paint: 1, glass: 2, chrome: 3, head: 4, tail: 5, left: 6, right: 7, sign: 8, room: 9 } as const;
type KindId = (typeof Kind)[keyof typeof Kind];

type V3 = [number, number, number];
type Pt = readonly [number, number];
/** Colour and kind of a surface. */
type Skin = readonly [hex: number, kind: KindId];

const PAINT: Skin = [0xffffff, Kind.paint];
const GLASS: Skin = [0x1a2632, Kind.glass];
const TRIM: Skin = [0x17181b, Kind.matt];
const WELL: Skin = [0x08090a, Kind.matt];
const PLASTIC: Skin = [0x2b2e33, Kind.matt];
const SEAM: Skin = [0x24262b, Kind.matt];
const CHROME: Skin = [0xc4cbd2, Kind.chrome];
const HEAD: Skin = [0xdfe8ee, Kind.head];
const TAIL: Skin = [0x9c0f14, Kind.tail];
const LEFT: Skin = [0xd9750f, Kind.left];
const RIGHT: Skin = [0xd9750f, Kind.right];
const BLACK: Skin = [0x101114, Kind.chrome];

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const mix = (a: V3, b: V3, t: number): V3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** Straight lines through (position, value) points, held flat outside the first and last point. */
function table(points: readonly Pt[]): (at: number) => number {
  return (at) => {
    let previous = points[0]!;
    if (at <= previous[0]) return previous[1];
    for (const p of points) {
      if (at <= p[0]) return lerp(previous[1], p[1], (at - previous[0]) / Math.max(1e-6, p[0] - previous[0]));
      previous = p;
    }
    return previous[1];
  };
}

/** 3 x 5 dot letters, rows from the top. */
const FONT: Readonly<Record<string, string>> = {
  T: "111010010010010",
  A: "010101111101101",
  X: "101101010101101",
  I: "111010010010111",
  C: "111100100100111",
  Y: "101101010010010",
  "1": "010110010010111",
  "0": "111101101101111",
};

/** Collects triangles, then smooths the normals and turns them into one geometry. */
class Kit {
  private readonly points: number[] = [];
  private readonly colors: number[] = [];
  private readonly kinds: number[] = [];
  /** Per triangle: the piece it belongs to. Normals are only smoothed within a piece. */
  private readonly pieces: number[] = [];
  private piece = 0;
  private readonly color = new THREE.Color();

  /** Start a new piece. */
  next(): void {
    this.piece += 1;
  }

  tri(a: V3, b: V3, c: V3, [hex, kind]: Skin): void {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    // Collapsed triangles (the arch walls between the wheels) are left out.
    if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) < 1e-7) return;
    this.points.push(...a, ...b, ...c);
    this.color.setHex(hex);
    for (let i = 0; i < 3; i += 1) this.colors.push(this.color.r, this.color.g, this.color.b);
    this.kinds.push(kind, kind, kind);
    this.pieces.push(this.piece);
  }

  /** Corners in order round the edge; the face is turned towards `out`. */
  quad(a: V3, b: V3, c: V3, d: V3, out: V3, skin: Skin): void {
    const n = new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]).cross(new THREE.Vector3(d[0] - b[0], d[1] - b[1], d[2] - b[2]));
    if (n.x * out[0] + n.y * out[1] + n.z * out[2] >= 0) {
      this.tri(a, b, c, skin);
      this.tri(a, c, d, skin);
    } else {
      this.tri(a, c, b, skin);
      this.tri(a, d, c, skin);
    }
  }

  /** A box; `skip` leaves out faces that cannot be seen, by their direction ("-x", "+y", ...). */
  box(w: number, h: number, d: number, x: number, y: number, z: number, skin: Skin, skip = ""): void {
    this.next();
    const at = (i: number, j: number, k: number): V3 => [x + (i * w) / 2, y + (j * h) / 2, z + (k * d) / 2];
    for (const s of [-1, 1]) {
      const sign = s < 0 ? "-" : "+";
      if (!skip.includes(`${sign}x`)) this.quad(at(s, -1, -1), at(s, 1, -1), at(s, 1, 1), at(s, -1, 1), [s, 0, 0], skin);
      if (!skip.includes(`${sign}y`)) this.quad(at(-1, s, -1), at(1, s, -1), at(1, s, 1), at(-1, s, 1), [0, s, 0], skin);
      if (!skip.includes(`${sign}z`)) this.quad(at(-1, -1, s), at(1, -1, s), at(1, 1, s), at(-1, 1, s), [0, 0, s], skin);
    }
  }

  /** An upright rectangle facing the front (`end` -1) or the back (1). */
  plate(w: number, h: number, x: number, y: number, z: number, end: number, skin: Skin): void {
    this.next();
    const [a, b, c, d] = [x - w / 2, x + w / 2, y - h / 2, y + h / 2];
    this.quad([a, c, z], [b, c, z], [b, d, z], [a, d, z], [0, 0, end], skin);
  }

  /** An upright disc facing the front or the back. */
  disc(r: number, x: number, y: number, z: number, end: number, skin: Skin, sides = 10): void {
    this.next();
    const at = (i: number): V3 => {
      const a = (i / sides) * Math.PI * 2;
      return [x + Math.cos(a) * r, y + Math.sin(a) * r, z];
    };
    for (let i = 0; i < sides; i += 1) {
      if (end > 0) this.tri([x, y, z], at(i), at(i + 1), skin);
      else this.tri([x, y, z], at(i + 1), at(i), skin);
    }
  }

  /** Dot letters `h` high, centred, readable from the front (`end` -1) or the back (1). */
  text(word: string, h: number, x: number, y: number, z: number, end: number, skin: Skin): void {
    const dot = h / 5;
    const left = -((word.length * 4 - 1) * dot) / 2;
    [...word].forEach((letter, n) => {
      const dots = FONT[letter] ?? "";
      for (let row = 0; row < 5; row += 1) {
        for (let from = 0; from < 3; from += 1) {
          let to = from;
          while (to < 3 && dots[row * 3 + to] === "1") to += 1;
          if (to === from) continue;
          const u = left + (n * 4 + (from + to) / 2) * dot;
          this.plate((to - from) * dot, dot, x + end * u, y + (2 - row) * dot, z, end, skin);
          from = to;
        }
      }
    });
  }

  /** A number plate: white in front, yellow at the back, with unreadable characters. */
  numberPlate(y: number, z: number, end: number, w = 0.46): void {
    this.plate(w, w * 0.23, 0, y, z, end, [end < 0 ? 0xf2f2ec : 0xf0bd16, Kind.matt]);
    for (const x of [-0.34, -0.17, 0.12, 0.3]) this.plate(w * 0.1, w * 0.13, x * w, y, z + end * 0.004, end, TRIM);
  }

  /** Smooth across bends up to `crease` radians, large faces counting more, and index the result. */
  geometry(crease: number): THREE.BufferGeometry {
    const count = this.points.length / 3;
    const faces: THREE.Vector3[] = [];
    const around = new Map<number, number[]>();
    const p = (i: number): THREE.Vector3 => new THREE.Vector3().fromArray(this.points, i * 3);
    // Piece and place (to half a millimetre, within 8 m) in one number.
    const step = (value: number): number => Math.round(value * 2000) + 16384;
    const key = (i: number): number =>
      ((this.pieces[Math.floor(i / 3)]! * 32768 + step(this.points[i * 3]!)) * 32768 + step(this.points[i * 3 + 1]!)) * 32768 +
      step(this.points[i * 3 + 2]!);
    const cos = Math.cos(crease);
    for (let i = 0; i < count; i += 1) {
      if (i % 3 === 0) faces.push(p(i + 1).sub(p(i)).cross(p(i + 2).sub(p(i))));
      const k = key(i);
      const list = around.get(k);
      if (list) list.push(faces.length - 1);
      else around.set(k, [faces.length - 1]);
    }
    const normals = new Float32Array(count * 3);
    const sum = new THREE.Vector3();
    for (let i = 0; i < count; i += 1) {
      const own = faces[Math.floor(i / 3)]!;
      sum.set(0, 0, 0);
      for (const f of around.get(key(i))!) {
        const face = faces[f]!;
        if (face.dot(own) >= cos * face.length() * own.length() - 1e-12) sum.add(face);
      }
      sum.normalize().toArray(normals, i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.points, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute("aKind", new THREE.Float32BufferAttribute(this.kinds, 1));
    return mergeVertices(g, 1e-4);
  }
}

// ------------------------------------------------------------------ hull

interface HullSpec {
  /** (z, half width) from nose to tail, seen from above. */
  readonly plan: readonly Pt[];
  /** (z, height) of the bonnet, the waist under the cabin and the boot. */
  readonly top: readonly Pt[];
  /** (z, height) of the sill. */
  readonly bottom: readonly Pt[];
  readonly axles: readonly [number, number];
  /** Wheel radius, and radius of the arch over it. */
  readonly wheel: number;
  readonly arch: number;
  /** Half width at the shoulder, as a share of the widest, and how far it lies below the top. */
  readonly shoulder: Pt;
  readonly crown?: number;
  /** The lowest part of the sides, if it is not painted. */
  readonly sill?: Skin;
  readonly skin?: Skin;
  /** Between these z a cabin stands on the hull; the top there cannot be seen and is left out. */
  readonly covered?: Pt;
  /** An open load bed between two z, with its floor height. */
  readonly bed?: readonly [number, number, number];
}

/** Side panel: (share of the height from sill to shoulder, share of the half width). */
const FLANK: readonly Pt[] = [
  [0, 0.955],
  [0.24, 0.985],
  [0.68, 1],
];

class Hull {
  readonly nose: number;
  readonly tail: number;
  private readonly half: (z: number) => number;
  private readonly topAt: (z: number) => number;
  private readonly bottomAt: (z: number) => number;
  private readonly flank: (share: number) => number;

  constructor(
    private readonly kit: Kit,
    private readonly spec: HullSpec,
  ) {
    this.half = table(spec.plan);
    this.topAt = table(spec.top);
    this.bottomAt = table(spec.bottom);
    this.flank = table([...FLANK, [1, spec.shoulder[0]]]);
    this.nose = spec.plan[0]![0];
    this.tail = spec.plan[spec.plan.length - 1]![0];
    this.build();
  }

  /** Where the side is at (z, y): its distance from the middle of the car. */
  side(z: number, y: number): number {
    const bottom = this.bottomAt(z);
    return this.half(z) * this.flank((y - bottom) / (this.topAt(z) - this.spec.shoulder[1] - bottom));
  }

  private build(): void {
    const { axles, wheel, arch, shoulder, crown = 0.012, sill = PAINT, skin = PAINT, bed, covered } = this.spec;
    const fixed: number[] = [];
    const steps = 6;
    for (const a of axles) {
      for (let i = 0; i <= steps; i += 1) fixed.push(a - arch * Math.cos((Math.PI * i) / steps));
      fixed.push(a - arch - 0.004, a + arch + 0.004);
    }
    if (bed) fixed.push(bed[0], bed[0] + 0.004, bed[1] - 0.004, bed[1]);
    const zs = [...fixed];
    for (const [z] of [...this.spec.plan, ...this.spec.top]) if (zs.every((other) => Math.abs(other - z) > 0.03)) zs.push(z);
    zs.sort((a, b) => a - b);

    const inBed = (z: number): boolean => bed !== undefined && z > bed[0] + 0.002 && z < bed[1] - 0.002;
    const rings = zs.map((z): V3[] => {
      const hw = this.half(z);
      const top = this.topAt(z);
      const bottom = this.bottomAt(z);
      const edge = top - shoulder[1];
      let well = bottom;
      for (const a of axles) {
        const d = Math.abs(z - a);
        if (d <= arch + 1e-6) well = wheel + Math.sqrt(Math.max(0, arch * arch - d * d));
      }
      const inner = Math.max(0.2, this.half(0) - 0.42);
      const right: V3[] = [
        [inner, bottom, z],
        [inner, well, z],
      ];
      for (const [share] of [...FLANK, [1, 0] as const]) {
        const y = Math.max(well, bottom + (edge - bottom) * share);
        right.push([this.side(z, y), y, z]);
      }
      const rim = hw * shoulder[0] - 0.07;
      if (inBed(z)) right.push([rim, top, z], [rim - 0.01, bed![2], z]);
      else right.push([rim, top - crown * 0.4, z], [hw * 0.45, top + crown, z]);
      return [...right, ...right.map(([x, y]): V3 => [-x, y, z]).reverse()];
    });

    this.kit.next();
    const last = rings[0]!.length - 2;
    for (let j = 0; j < rings.length - 1; j += 1) {
      const r0 = rings[j]!;
      const r1 = rings[j + 1]!;
      const loading = inBed(zs[j]!) || inBed(zs[j + 1]!);
      const hidden = covered !== undefined && zs[j]! > covered[0] && zs[j + 1]! < covered[1];
      for (let i = 0; i <= last; i += 1) {
        const fromEdge = Math.min(i, last - i);
        if (hidden && fromEdge > 5) continue;
        const s = fromEdge < 2 ? WELL : fromEdge === 2 ? sill : loading && fromEdge > 5 ? PLASTIC : skin;
        this.kit.tri(r0[i]!, r0[i + 1]!, r1[i]!, s);
        this.kit.tri(r0[i + 1]!, r1[i + 1]!, r1[i]!, s);
      }
    }
    // Close the nose and the tail.
    for (const end of [-1, 1]) {
      const ring = rings[end < 0 ? 0 : rings.length - 1]!.slice(2, -2);
      this.kit.next();
      for (let i = 0; i < ring.length / 2 - 1; i += 1) {
        const k = ring.length - 1 - i;
        this.kit.quad(ring[i]!, ring[i + 1]!, ring[k - 1]!, ring[k]!, [0, 0, end], i === 0 ? sill : skin);
      }
    }
  }

  /** A patch on both sides of the hull (or one: `only` -1 left, 1 right), between two z and two heights. */
  strip(z0: number, z1: number, y0: number, y1: number, skin: Skin, only = 0, lift = 0.006): void {
    const cuts = [z0, ...this.spec.plan.map((p) => p[0]).filter((z) => z > z0 + 0.02 && z < z1 - 0.02), z1];
    for (const s of only === 0 ? [-1, 1] : [only]) {
      this.kit.next();
      for (let i = 0; i < cuts.length - 1; i += 1) {
        const at = (z: number, y: number): V3 => [s * (this.side(z, y) + lift), y, z];
        const [a, b] = [cuts[i]!, cuts[i + 1]!];
        this.kit.quad(at(a, y0), at(b, y0), at(b, y1), at(a, y1), [s, 0, 0], skin);
      }
    }
  }

  /** Door gaps at these z, up to the shoulder. */
  seams(zs: readonly number[]): void {
    for (const z of zs) {
      const bottom = this.bottomAt(z);
      const edge = this.topAt(z) - this.spec.shoulder[1];
      let low = lerp(bottom, edge, 0.12);
      for (const share of [0.68, 1]) {
        const high = lerp(bottom, edge, share);
        this.strip(z - 0.008, z + 0.008, low, high, SEAM);
        low = high;
      }
    }
  }

  /**
   * A band round the nose (`end` -1) or the tail (1), following the rounded corners: from `from`
   * to `to` metres along the outline, starting in the middle. On both sides of the car, or on one.
   */
  band(end: number, from: number, to: number, y0: number, y1: number, skin: Skin, lift = 0.01, only = 0): void {
    const plan = end < 0 ? this.spec.plan : [...this.spec.plan].reverse();
    const outline: V3[] = [[0, 0, plan[0]![0]], ...plan.map(([z, x]): V3 => [x, 0, z])];
    const path: V3[] = [];
    let walked = 0;
    for (let i = 0; i < outline.length - 1 && walked < to; i += 1) {
      const [a, b] = [outline[i]!, outline[i + 1]!];
      const length = Math.hypot(b[0] - a[0], b[2] - a[2]);
      const normal: Pt = [((b[2] - a[2]) * -end) / length, ((b[0] - a[0]) * end) / length];
      const put = (t: number): void => {
        const p = mix(a, b, t);
        path.push([p[0] + normal[0] * lift, 0, p[2] + normal[1] * lift]);
      };
      if (walked + length > from) {
        if (path.length === 0) put(Math.max(0, (from - walked) / length));
        put(Math.min(1, (to - walked) / length));
      }
      walked += length;
    }
    for (const s of only === 0 ? [-1, 1] : [only]) {
      this.kit.next();
      for (let i = 0; i < path.length - 1; i += 1) {
        const at = (p: V3, y: number): V3 => [s * p[0], y, p[2]];
        const [a, b] = [path[i]!, path[i + 1]!];
        this.kit.quad(at(a, y0), at(b, y0), at(b, y1), at(a, y1), [s * 0.2, 0, end], skin);
        // A thick band (a bumper) also has an upper side.
        if (lift > 0.02) {
          const inside = (p: V3): V3 => [s * p[0] * 0.93, y1, p[2] - end * lift * 1.6];
          this.kit.quad(at(a, y1), at(b, y1), inside(b), inside(a), [0, 1, 0], skin);
        }
      }
    }
  }
}

// ------------------------------------------------------------------ cabin

interface CabinSpec {
  /** Foot of the windscreen, front and back of the roof, foot of the rear screen: (z, height) each. */
  readonly line: readonly [Pt, Pt, Pt, Pt];
  /** Half widths: foot of the windscreen, roof, foot of the rear screen. */
  readonly half: readonly [number, number, number];
  readonly crown?: number;
  readonly bevel?: number;
  /** Glass of the screens, as shares of their height; null for a blind panel. */
  readonly front: Pt;
  readonly rear: Pt | null;
  /** Side windows: from and to along the cabin (0 front, 1 back), between two shares of the height. */
  readonly panes: readonly Pt[];
  readonly paneHeight: Pt;
  readonly roof?: Skin;
  readonly pillars?: Skin;
  readonly glass?: Skin;
}

class Cabin {
  /** Shares of the half width where the roof line bends. */
  private readonly bends: readonly number[];
  private readonly corners: readonly [(u: number) => V3, (u: number) => V3, (u: number) => V3, (u: number) => V3];

  constructor(
    private readonly kit: Kit,
    spec: CabinSpec,
  ) {
    const { line, half, crown = 0.03, bevel = 0.05 } = spec;
    // The roof edge drops by `bevel` over the last bit of its width; everything runs in straight
    // pieces through the same shares, so the glass lies exactly over the panel behind it.
    const bend = 1 - (bevel * 1.3) / half[1];
    const us = [-1, -bend, -0.45, 0.45, bend, 1];
    this.bends = us;
    const edge = ([z, y]: Pt, hw: number, bow: number, roof: boolean): ((u: number) => V3) => {
      const zAt = table(us.map((u): Pt => [u, z + bow * (1 - u * u)]));
      const yAt = table(us.map((u): Pt => [u, roof ? y - (Math.abs(u) === 1 ? bevel + crown : crown * u * u) : y]));
      return (u) => [hw * u, yAt(u), zAt(u)];
    };
    this.corners = [
      edge(line[0], half[0], -0.06, false),
      edge(line[1], half[1], -0.05, true),
      edge(line[2], half[1], 0.02, true),
      edge(line[3], half[2], 0.03, false),
    ];
    const [foot0, roof0, roof1, foot1] = this.corners;
    const pillars = spec.pillars ?? PAINT;
    kit.next();
    this.patch(foot0, roof0, us, 0, 1, 0, [0, 0.5, -1], pillars);
    this.patch(roof0, roof1, us, 0, 1, 0, [0, 1, 0], spec.roof ?? PAINT);
    this.patch(foot1, roof1, us, 0, 1, 0, [0, 0.5, 1], pillars);
    for (const s of [-1, 1]) kit.quad(foot0(s), foot1(s), roof1(s), roof0(s), [s, 0, 0], pillars);
    const side = Math.min(0.91, bend);
    const pane = [-side, -0.45, 0.45, side];
    const glass = spec.glass ?? GLASS;
    kit.next();
    this.patch(foot0, roof0, pane, spec.front[0], spec.front[1], 0.006, [0, 0.5, -1], GLASS);
    kit.next();
    if (spec.rear) this.patch(foot1, roof1, pane, spec.rear[0], spec.rear[1], 0.006, [0, 0.5, 1], GLASS);
    for (const [a, b] of spec.panes) this.pane(a, b, spec.paneHeight[0], spec.paneHeight[1], glass);
  }

  private patch(a: (u: number) => V3, b: (u: number) => V3, us: readonly number[], t0: number, t1: number, lift: number, out: V3, skin: Skin): void {
    const raise = (p: V3): V3 => [p[0], p[1] + out[1] * lift, p[2] + out[2] * lift];
    for (let i = 0; i < us.length - 1; i += 1) {
      const at = (u: number, t: number): V3 => raise(mix(a(u), b(u), t));
      const [u0, u1] = [us[i]!, us[i + 1]!];
      this.kit.quad(at(u0, t0), at(u1, t0), at(u1, t1), at(u0, t1), out, skin);
    }
  }

  /** A patch on both sides of the cabin, or on one: from `a` to `b` (`bTop` at the top) along it, `h0` to `h1` up it. */
  pane(a: number, b: number, h0: number, h1: number, skin: Skin, only = 0, lift = 0.006, bTop = b): void {
    const [foot0, roof0, roof1, foot1] = this.corners;
    for (const s of only === 0 ? [-1, 1] : [only]) {
      const at = (along: number, h: number): V3 => {
        const p = mix(mix(foot0(s), foot1(s), along), mix(roof0(s), roof1(s), along), h);
        return [p[0] + s * lift, p[1] + lift * 0.4, p[2]];
      };
      this.kit.next();
      this.kit.quad(at(a, h0), at(b, h0), at(bTop, h1), at(a, h1), [s, 0, 0], skin);
    }
  }

  /** An upright line at `z`, `w` wide, on both sides of the cabin. */
  seam(z: number, h0: number, h1: number, w = 0.016): void {
    const [foot0, roof0, roof1, foot1] = this.corners;
    for (const s of [-1, 1]) {
      const at = (zAt: number, h: number): V3 => {
        const front = mix(foot0(s), roof0(s), h);
        const p = mix(front, mix(foot1(s), roof1(s), h), (zAt - front[2]) / (lerp(foot1(s)[2], roof1(s)[2], h) - front[2]));
        return [p[0] + s * 0.006, p[1], p[2]];
      };
      this.kit.next();
      this.kit.quad(at(z - w / 2, h0), at(z + w / 2, h0), at(z + w / 2, h1), at(z - w / 2, h1), [s, 0, 0], SEAM);
    }
  }

  /** A pane on the front (`end` -1) or rear screen, between two shares of the width and the height. */
  screen(end: number, u0: number, u1: number, h0: number, h1: number, skin: Skin, lift = 0.012): void {
    const [foot0, roof0, roof1, foot1] = this.corners;
    this.kit.next();
    const us = [u0, ...this.bends.filter((u) => u > u0 + 0.01 && u < u1 - 0.01), u1];
    this.patch(end < 0 ? foot0 : foot1, end < 0 ? roof0 : roof1, us, h0, h1, lift, [0, 0.5, end], skin);
  }
}

// ------------------------------------------------------------------ the ten cars

/** A lamp pair (x is ±), for the glow at night. */
export interface LampSpot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface TrafficShape {
  readonly body: THREE.BufferGeometry;
  readonly wheelRadius: number;
  readonly wheelWidth: number;
  /** Distance of the wheels' middle from the car's middle. */
  readonly wheelX: number;
  readonly axles: readonly [number, number];
  readonly head: LampSpot;
  readonly tail: LampSpot;
  /** Colour of the rims. */
  readonly rim: number;
  /** Colour it always has, or null for one of the paints. */
  readonly livery: number | null;
}

interface Draft {
  readonly hull: HullSpec;
  readonly wheelWidth: number;
  readonly head: LampSpot;
  readonly tail: LampSpot;
  readonly rim: number;
  readonly livery?: number;
}

function finish(kit: Kit, draft: Draft): TrafficShape {
  const widest = Math.max(...draft.hull.plan.map((p) => p[1]));
  return {
    body: kit.geometry(0.85),
    wheelRadius: draft.hull.wheel,
    wheelWidth: draft.wheelWidth,
    wheelX: widest - draft.wheelWidth / 2 - 0.025,
    axles: draft.hull.axles,
    head: draft.head,
    tail: draft.tail,
    rim: draft.rim,
    livery: draft.livery ?? null,
  };
}

/** Door mirrors, one on each side. */
function mirrors(kit: Kit, x: number, y: number, z: number, skin: Skin, h = 0.12): void {
  for (const s of [-1, 1]) kit.box(0.17, h, 0.09, s * (x + 0.04), y, z, skin, s < 0 ? "+x" : "-x");
}

/** Door handles. */
function handles(hull: Hull, zs: readonly number[], y: number, skin: Skin): void {
  for (const z of zs) hull.strip(z, z + 0.16, y, y + 0.03, skin, 0, 0.02);
}

/** Amber lamps at the nose and the tail, left and right. */
function signals(hull: Hull, end: number, from: number, to: number, y0: number, y1: number): void {
  hull.band(end, from, to, y0, y1, LEFT, 0.014, -1);
  hull.band(end, from, to, y0, y1, RIGHT, 0.014, 1);
}

/** Tiny one-box city car: high round cabin, dark roof, round eyes. */
function micro(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-1.42, 0.52], [-1.36, 0.66], [-1.2, 0.735], [-0.6, 0.765], [0.9, 0.77], [1.24, 0.735], [1.37, 0.65], [1.42, 0.52]],
    top: [[-1.42, 0.6], [-1.34, 0.72], [-1.1, 0.83], [-0.8, 0.88], [1.2, 0.9], [1.37, 0.88], [1.42, 0.78]],
    bottom: [[-1.42, 0.27], [-1.2, 0.2], [1.2, 0.2], [1.42, 0.3]],
    axles: [-0.96, 0.94],
    covered: [-0.75, 1.1],
    wheel: 0.275,
    arch: 0.325,
    shoulder: [0.95, 0.05],
  };
  const hull = new Hull(kit, spec);
  new Cabin(kit, {
    line: [[-1.12, 0.79], [-0.42, 1.49], [1.02, 1.47], [1.36, 0.86]],
    half: [0.69, 0.57, 0.68],
    bevel: 0.1,
    front: [0.1, 0.93],
    rear: [0.24, 0.88],
    panes: [[0.13, 0.58], [0.625, 0.88]],
    paneHeight: [0.1, 0.86],
    roof: BLACK,
    pillars: [0xd4d9de, Kind.chrome],
  });
  hull.seams([-0.5, 0.36]);
  handles(hull, [0.12], 0.72, CHROME);
  hull.band(-1, 0, 0.9, 0.26, 0.44, PLASTIC, 0.012);
  hull.band(1, 0, 0.9, 0.29, 0.5, PLASTIC, 0.012);
  kit.plate(0.62, 0.05, 0, 0.55, -1.428, -1, TRIM);
  for (const s of [-1, 1]) {
    kit.disc(0.105, s * 0.5, 0.615, -1.437, -1, CHROME, 12);
    kit.disc(0.085, s * 0.5, 0.615, -1.443, -1, HEAD, 12);
  }
  signals(hull, -1, 0.66, 0.78, 0.5, 0.56);
  hull.band(1, 0.44, 0.66, 0.6, 0.76, TAIL, 0.012);
  signals(hull, 1, 0.44, 0.66, 0.54, 0.6);
  mirrors(kit, 0.72, 0.95, -0.62, BLACK);
  kit.numberPlate(0.37, -1.438, -1, 0.4);
  kit.numberPlate(0.42, 1.438, 1, 0.4);
  return finish(kit, { hull: spec, wheelWidth: 0.17, head: { x: 0.5, y: 0.61, z: -1.45 }, tail: { x: 0.56, y: 0.68, z: 1.42 }, rim: 0xe4e8ec });
}

/** Small family hatchback: short bonnet, sloping tailgate with a roof spoiler. */
function hatchback(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-1.86, 0.6], [-1.8, 0.74], [-1.62, 0.82], [-0.8, 0.85], [1.3, 0.855], [1.68, 0.82], [1.81, 0.74], [1.86, 0.62]],
    top: [[-1.86, 0.6], [-1.78, 0.7], [-1.5, 0.78], [-0.9, 0.88], [1.6, 0.94], [1.8, 0.9], [1.86, 0.8]],
    bottom: [[-1.86, 0.26], [-1.6, 0.2], [1.6, 0.2], [1.86, 0.28]],
    axles: [-1.2, 1.25],
    covered: [-0.75, 1.45],
    wheel: 0.305,
    arch: 0.36,
    shoulder: [0.95, 0.055],
  };
  const hull = new Hull(kit, spec);
  new Cabin(kit, {
    line: [[-1.0, 0.85], [-0.24, 1.44], [1.12, 1.42], [1.74, 0.92]],
    half: [0.76, 0.6, 0.75],
    front: [0.08, 0.93],
    rear: [0.2, 0.86],
    panes: [[0.12, 0.47], [0.51, 0.84]],
    paneHeight: [0.14, 0.88],
  });
  kit.box(1.08, 0.035, 0.24, 0, 1.415, 1.22, PAINT);
  hull.seams([-0.72, 0.2, 0.92]);
  handles(hull, [-0.02, 0.7], 0.76, PAINT);
  hull.strip(-0.8, 0.86, 0.32, 0.37, PLASTIC, 0, 0.014);
  hull.band(-1, 0, 0.5, 0.29, 0.42, TRIM);
  hull.band(-1, 0, 0.36, 0.54, 0.6, TRIM);
  hull.band(-1, 0.4, 0.86, 0.52, 0.66, HEAD);
  signals(hull, -1, 0.86, 0.97, 0.52, 0.66);
  hull.band(1, 0, 0.8, 0.28, 0.42, PLASTIC, 0.012);
  hull.band(1, 0.52, 0.86, 0.62, 0.86, TAIL);
  signals(hull, 1, 0.52, 0.86, 0.56, 0.62);
  mirrors(kit, 0.8, 0.94, -0.62, PAINT);
  kit.numberPlate(0.46, -1.873, -1);
  kit.numberPlate(0.55, 1.875, 1);
  return finish(kit, { hull: spec, wheelWidth: 0.19, head: { x: 0.64, y: 0.59, z: -1.88 }, tail: { x: 0.68, y: 0.74, z: 1.86 }, rim: 0xb9c0c7 });
}

/** Three-box saloon with chrome trim. */
function sedan(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-2.21, 0.66], [-2.15, 0.79], [-1.95, 0.86], [-1.0, 0.89], [1.4, 0.895], [2.0, 0.86], [2.16, 0.79], [2.21, 0.68]],
    top: [[-2.21, 0.6], [-2.13, 0.69], [-1.8, 0.76], [-0.95, 0.86], [1.35, 0.92], [2.08, 0.91], [2.21, 0.84]],
    bottom: [[-2.21, 0.27], [-1.95, 0.2], [1.95, 0.2], [2.21, 0.3]],
    axles: [-1.38, 1.32],
    covered: [-0.8, 1.25],
    wheel: 0.315,
    arch: 0.375,
    shoulder: [0.955, 0.055],
  };
  const hull = new Hull(kit, spec);
  new Cabin(kit, {
    line: [[-0.98, 0.84], [-0.18, 1.4], [0.72, 1.4], [1.52, 0.9]],
    half: [0.79, 0.6, 0.76],
    front: [0.07, 0.93],
    rear: [0.1, 0.9],
    panes: [[0.13, 0.48], [0.515, 0.83]],
    paneHeight: [0.14, 0.88],
  });
  hull.seams([-0.76, 0.16, 0.98]);
  handles(hull, [-0.06, 0.74], 0.75, CHROME);
  hull.strip(-0.9, 1.5, 0.845, 0.86, CHROME);
  hull.band(-1, 0, 0.44, 0.48, 0.61, CHROME);
  for (const y of [0.505, 0.54, 0.575]) hull.band(-1, 0, 0.41, y, y + 0.022, TRIM, 0.014);
  hull.band(-1, 0, 0.62, 0.29, 0.38, TRIM);
  hull.band(-1, 0.48, 0.88, 0.5, 0.63, HEAD);
  signals(hull, -1, 0.88, 1.0, 0.5, 0.63);
  hull.band(1, 0, 0.92, 0.42, 0.45, CHROME);
  hull.band(1, 0, 0.8, 0.3, 0.38, TRIM);
  hull.band(1, 0.42, 0.98, 0.64, 0.78, TAIL);
  signals(hull, 1, 0.42, 0.8, 0.585, 0.64);
  mirrors(kit, 0.83, 0.93, -0.58, PAINT);
  kit.numberPlate(0.43, -2.225, -1);
  kit.numberPlate(0.68, 2.225, 1);
  return finish(kit, { hull: spec, wheelWidth: 0.2, head: { x: 0.68, y: 0.57, z: -2.22 }, tail: { x: 0.64, y: 0.71, z: 2.21 }, rim: 0xc6ccd3 });
}

/** Estate car: the sedan's nose, the roof carried on to an upright tail, three side windows, rails. */
function estate(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-2.31, 0.66], [-2.25, 0.79], [-2.05, 0.86], [-1.1, 0.89], [1.6, 0.895], [2.2, 0.86], [2.29, 0.8], [2.31, 0.74]],
    top: [[-2.31, 0.6], [-2.23, 0.7], [-1.9, 0.77], [-1.05, 0.87], [2.2, 0.94], [2.31, 0.9]],
    bottom: [[-2.31, 0.27], [-2.05, 0.2], [2.05, 0.2], [2.31, 0.29]],
    axles: [-1.45, 1.3],
    covered: [-0.9, 2.0],
    wheel: 0.315,
    arch: 0.375,
    shoulder: [0.955, 0.055],
  };
  const hull = new Hull(kit, spec);
  new Cabin(kit, {
    line: [[-1.08, 0.85], [-0.3, 1.43], [1.86, 1.41], [2.24, 0.92]],
    half: [0.79, 0.63, 0.79],
    front: [0.07, 0.93],
    rear: [0.16, 0.86],
    panes: [[0.09, 0.34], [0.365, 0.62], [0.65, 0.92]],
    paneHeight: [0.14, 0.87],
  });
  for (const s of [-1, 1]) {
    kit.box(0.04, 0.03, 1.75, s * 0.55, 1.475, 0.82, CHROME, "-y");
    for (const z of [0.02, 1.62]) kit.box(0.04, 0.07, 0.07, s * 0.55, 1.43, z, CHROME, "-y+y");
  }
  hull.seams([-0.86, 0.06, 0.92]);
  handles(hull, [-0.16, 0.7], 0.76, CHROME);
  hull.strip(-1.0, 0.86, 0.31, 0.37, PLASTIC, 0, 0.014);
  hull.band(-1, 0, 0.42, 0.5, 0.61, TRIM);
  hull.band(-1, 0, 0.42, 0.545, 0.565, CHROME, 0.014);
  hull.band(-1, 0, 0.7, 0.29, 0.39, TRIM);
  hull.band(-1, 0.46, 0.88, 0.51, 0.64, HEAD);
  signals(hull, -1, 0.88, 1.0, 0.51, 0.64);
  hull.band(1, 0, 0.88, 0.28, 0.42, PLASTIC, 0.012);
  // Tall lamps at the corners of the tail.
  hull.band(1, 0.62, 0.86, 0.6, 0.88, TAIL);
  signals(hull, 1, 0.62, 0.86, 0.52, 0.6);
  mirrors(kit, 0.83, 0.94, -0.68, PAINT);
  kit.numberPlate(0.44, -2.325, -1);
  kit.numberPlate(0.62, 2.325, 1);
  return finish(kit, { hull: spec, wheelWidth: 0.2, head: { x: 0.68, y: 0.58, z: -2.32 }, tail: { x: 0.74, y: 0.73, z: 2.31 }, rim: 0x9aa2aa });
}

/** Low wide sports car: long wedge, cabin set back, fastback, big rear wing. */
function sports(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-2.06, 0.62], [-1.98, 0.8], [-1.7, 0.89], [-1.0, 0.905], [-0.2, 0.87], [0.7, 0.92], [1.3, 0.935], [1.9, 0.9], [2.0, 0.84], [2.06, 0.74]],
    top: [[-2.06, 0.42], [-1.96, 0.5], [-1.55, 0.62], [-1.2, 0.69], [-0.7, 0.74], [0.6, 0.8], [1.3, 0.86], [1.9, 0.86], [2.06, 0.78]],
    bottom: [[-2.06, 0.2], [-1.8, 0.15], [1.7, 0.16], [2.06, 0.3]],
    axles: [-1.25, 1.25],
    wheel: 0.325,
    arch: 0.365,
    shoulder: [0.9, 0.06],
    crown: 0.02,
  };
  const hull = new Hull(kit, spec);
  new Cabin(kit, {
    line: [[-0.72, 0.72], [0.12, 1.16], [0.5, 1.16], [1.62, 0.85]],
    half: [0.76, 0.52, 0.56],
    bevel: 0.06,
    front: [0.06, 0.94],
    rear: [0.3, 0.92],
    panes: [[0.14, 0.52], [0.56, 0.74]],
    paneHeight: [0.16, 0.86],
    roof: BLACK,
  });
  // Rear wing on two stays.
  kit.box(1.66, 0.035, 0.3, 0, 1.1, 1.9, BLACK);
  for (const s of [-1, 1]) {
    kit.box(0.03, 0.14, 0.34, s * 0.83, 1.09, 1.9, BLACK);
    kit.box(0.045, 0.26, 0.14, s * 0.5, 0.96, 1.88, BLACK, "-y+y");
    // Twin tailpipes.
    kit.disc(0.05, s * 0.3, 0.34, 2.085, 1, CHROME, 8);
    kit.disc(0.034, s * 0.3, 0.34, 2.09, 1, WELL, 8);
  }
  hull.seams([-0.62, 0.42]);
  hull.strip(0.5, 0.78, 0.42, 0.64, TRIM);
  hull.strip(-0.84, 0.84, 0.17, 0.235, BLACK, 0, 0.03);
  hull.band(-1, 0, 1.05, 0.15, 0.19, BLACK, 0.034);
  hull.band(-1, 0, 0.42, 0.24, 0.36, TRIM);
  hull.band(-1, 0.5, 0.72, 0.24, 0.36, TRIM);
  hull.band(-1, 0.54, 0.98, 0.375, 0.435, HEAD);
  signals(hull, -1, 0.98, 1.1, 0.375, 0.435);
  hull.band(1, 0, 0.86, 0.29, 0.44, TRIM);
  hull.band(1, 0, 0.96, 0.655, 0.72, TAIL);
  signals(hull, 1, 0.55, 0.86, 0.59, 0.64);
  // Two vents in the bonnet.
  for (const s of [-1, 1]) kit.quad([s * 0.2, 0.72, -1.2], [s * 0.42, 0.72, -1.2], [s * 0.42, 0.765, -0.86], [s * 0.2, 0.765, -0.86], [0, 1, 0], TRIM);
  mirrors(kit, 0.8, 0.83, -0.34, BLACK, 0.09);
  kit.numberPlate(0.3, -2.075, -1, 0.4);
  kit.numberPlate(0.52, 2.075, 1);
  return finish(kit, { hull: spec, wheelWidth: 0.25, head: { x: 0.74, y: 0.41, z: -2.04 }, tail: { x: 0.68, y: 0.69, z: 2.06 }, rim: 0x3a3f46 });
}

/** Boxy off-roader: upright screens, dark cladding, big wheels, roof bars, spare wheel at the back. */
function suv(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-2.27, 0.84], [-2.22, 0.92], [-2.05, 0.955], [2.0, 0.955], [2.1, 0.92], [2.14, 0.86]],
    top: [[-2.27, 0.94], [-2.2, 1.0], [-1.15, 1.06], [2.05, 1.1], [2.14, 1.07]],
    bottom: [[-2.27, 0.42], [-2.0, 0.32], [1.9, 0.32], [2.14, 0.42]],
    axles: [-1.4, 1.4],
    covered: [-0.9, 1.95],
    wheel: 0.39,
    arch: 0.465,
    shoulder: [0.975, 0.045],
    sill: PLASTIC,
  };
  const hull = new Hull(kit, spec);
  new Cabin(kit, {
    line: [[-1.06, 1.05], [-0.66, 1.71], [1.96, 1.71], [2.1, 1.08]],
    half: [0.9, 0.82, 0.9],
    crown: 0.02,
    bevel: 0.04,
    front: [0.09, 0.92],
    rear: [0.16, 0.86],
    panes: [[0.075, 0.335], [0.37, 0.625], [0.665, 0.95]],
    paneHeight: [0.12, 0.86],
    roof: BLACK,
  });
  for (const s of [-1, 1]) kit.box(0.05, 0.05, 2.2, s * 0.7, 1.765, 0.6, BLACK, "-y");
  for (const z of [-0.3, 0.6, 1.5]) kit.box(1.4, 0.035, 0.06, 0, 1.76, z, BLACK, "-y-x+x");
  // Spare wheel in a painted cover.
  kit.next();
  const rim = (i: number, r: number, z: number): V3 => [Math.cos((i / 14) * Math.PI * 2) * r, 0.92 + Math.sin((i / 14) * Math.PI * 2) * r, z];
  for (let i = 0; i < 14; i += 1) {
    const out = rim(i + 0.5, 1, 0);
    kit.quad(rim(i, 0.35, 2.13), rim(i + 1, 0.35, 2.13), rim(i + 1, 0.35, 2.31), rim(i, 0.35, 2.31), [out[0], out[1] - 0.92, 0], TRIM);
  }
  kit.disc(0.35, 0, 0.92, 2.31, 1, TRIM, 14);
  kit.disc(0.27, 0, 0.92, 2.316, 1, PAINT, 14);
  hull.seams([-0.88, 0.04, 0.9]);
  handles(hull, [-0.18, 0.68], 0.9, BLACK);
  hull.band(-1, 0, 1.1, 0.42, 0.62, PLASTIC, 0.045);
  hull.band(-1, 0, 0.56, 0.68, 0.89, TRIM);
  for (const x of [-0.42, -0.28, -0.14, 0, 0.14, 0.28, 0.42]) kit.plate(0.05, 0.17, x, 0.785, -2.29, -1, CHROME);
  for (const s of [-1, 1]) {
    kit.plate(0.22, 0.21, s * 0.7, 0.785, -2.283, -1, TRIM);
    kit.disc(0.095, s * 0.69, 0.785, -2.29, -1, HEAD, 12);
  }
  signals(hull, -1, 0.85, 0.96, 0.72, 0.85);
  hull.band(1, 0, 1.0, 0.42, 0.58, PLASTIC, 0.045);
  hull.band(1, 0.68, 0.9, 0.74, 0.98, TAIL);
  signals(hull, 1, 0.68, 0.9, 0.65, 0.74);
  mirrors(kit, 0.93, 1.15, -0.76, BLACK, 0.17);
  kit.numberPlate(0.52, -2.325, -1);
  kit.numberPlate(0.5, 2.195, 1);
  return finish(kit, { hull: spec, wheelWidth: 0.25, head: { x: 0.69, y: 0.785, z: -2.3 }, tail: { x: 0.79, y: 0.86, z: 2.14 }, rim: 0x6a7078 });
}

/** The city's taxi: a roomy yellow saloon with a chequered band and a lit sign on the roof. */
function taxi(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-2.24, 0.72], [-2.18, 0.83], [-2.0, 0.875], [-1.0, 0.9], [1.5, 0.905], [2.1, 0.875], [2.2, 0.83], [2.24, 0.74]],
    top: [[-2.24, 0.68], [-2.16, 0.77], [-1.8, 0.84], [-1.05, 0.91], [1.5, 0.96], [2.12, 0.95], [2.24, 0.88]],
    bottom: [[-2.24, 0.28], [-1.95, 0.22], [1.95, 0.22], [2.24, 0.3]],
    axles: [-1.4, 1.35],
    covered: [-0.9, 1.3],
    wheel: 0.32,
    arch: 0.38,
    shoulder: [0.96, 0.05],
    sill: BLACK,
  };
  const hull = new Hull(kit, spec);
  new Cabin(kit, {
    line: [[-1.1, 0.89], [-0.38, 1.48], [0.92, 1.48], [1.58, 0.94]],
    half: [0.81, 0.66, 0.8],
    front: [0.07, 0.93],
    rear: [0.1, 0.9],
    panes: [[0.12, 0.475], [0.51, 0.86]],
    paneHeight: [0.12, 0.88],
  });
  // Roof sign.
  kit.box(0.66, 0.15, 0.22, 0, 1.572, 0.1, [0xfff3c4, Kind.sign], "-y");
  kit.box(0.72, 0.02, 0.28, 0, 1.49, 0.1, BLACK, "-y");
  for (const end of [-1, 1]) kit.text("TAXI", 0.1, 0, 1.572, 0.1 + end * 0.114, end, BLACK);
  // Two rows of chequers between the wheels.
  const square = 0.09;
  for (let i = 0; i < 20; i += 1) {
    const z = -0.92 + i * square;
    const y = 0.6 + (i % 2) * square;
    hull.strip(z, z + square, y, y + square, BLACK);
  }
  hull.seams([-0.84, 0.12, 0.92]);
  handles(hull, [-0.1, 0.7], 0.81, BLACK);
  hull.band(-1, 0, 1.0, 0.34, 0.47, BLACK, 0.03);
  hull.band(-1, 0, 0.46, 0.53, 0.68, CHROME);
  hull.band(-1, 0, 0.43, 0.555, 0.655, TRIM, 0.014);
  hull.band(-1, 0.5, 0.82, 0.54, 0.69, HEAD);
  signals(hull, -1, 0.82, 0.97, 0.54, 0.69);
  hull.band(1, 0, 1.0, 0.34, 0.47, BLACK, 0.03);
  hull.band(1, 0.52, 0.92, 0.66, 0.84, TAIL);
  signals(hull, 1, 0.52, 0.86, 0.59, 0.66);
  mirrors(kit, 0.85, 0.98, -0.7, BLACK);
  kit.numberPlate(0.405, -2.282, -1);
  kit.numberPlate(0.7, 2.255, 1);
  return finish(kit, {
    hull: spec,
    wheelWidth: 0.2,
    head: { x: 0.68, y: 0.61, z: -2.25 },
    tail: { x: 0.7, y: 0.75, z: 2.24 },
    rim: 0x23262a,
    livery: 0xffb300,
  });
}

/** Pickup: high bonnet, upright cab, an open bed with a roll bar. */
function pickup(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-2.58, 0.84], [-2.52, 0.92], [-2.3, 0.955], [2.45, 0.955], [2.54, 0.92], [2.57, 0.88]],
    top: [[-2.58, 0.96], [-2.5, 1.03], [-1.3, 1.1], [0.6, 1.13], [2.57, 1.13]],
    bottom: [[-2.58, 0.48], [-2.3, 0.38], [2.3, 0.4], [2.57, 0.5]],
    axles: [-1.75, 1.55],
    covered: [-1.1, 0.55],
    wheel: 0.4,
    arch: 0.475,
    shoulder: [0.975, 0.04],
    sill: PLASTIC,
    bed: [0.72, 2.5, 0.72],
  };
  const hull = new Hull(kit, spec);
  new Cabin(kit, {
    line: [[-1.3, 1.08], [-0.68, 1.79], [0.42, 1.79], [0.62, 1.12]],
    half: [0.9, 0.78, 0.9],
    crown: 0.025,
    front: [0.08, 0.93],
    rear: [0.2, 0.85],
    panes: [[0.13, 0.56], [0.61, 0.9]],
    paneHeight: [0.12, 0.88],
  });
  // Roll bar behind the cab, with two lamps on it.
  kit.box(1.62, 0.07, 0.08, 0, 1.68, 0.86, CHROME);
  for (const s of [-1, 1]) {
    kit.box(0.08, 0.6, 0.08, s * 0.77, 1.38, 0.86, CHROME, "-y+y");
    kit.box(0.2, 0.1, 0.06, s * 0.35, 1.765, 0.86, BLACK);
    // Side steps.
    kit.box(0.14, 0.05, 1.7, s * 0.9, 0.36, -0.2, BLACK, "-y");
    kit.plate(0.13, 0.36, s * 0.86, 0.9, 2.584, 1, TAIL);
    kit.plate(0.13, 0.09, s * 0.86, 0.67, 2.584, 1, s < 0 ? LEFT : RIGHT);
  }
  hull.seams([-1.08, -0.1, 0.66]);
  handles(hull, [-0.32, 0.44], 0.94, CHROME);
  hull.band(-1, 0, 1.1, 0.48, 0.66, CHROME, 0.05);
  hull.band(-1, 0, 0.58, 0.71, 0.93, TRIM);
  hull.band(-1, 0, 0.58, 0.8, 0.84, CHROME, 0.016);
  hull.band(-1, 0.6, 0.9, 0.74, 0.92, HEAD);
  signals(hull, -1, 0.9, 1.02, 0.74, 0.92);
  kit.box(1.84, 0.13, 0.16, 0, 0.55, 2.57, CHROME, "-z");
  kit.box(0.3, 0.05, 0.03, 0, 1.0, 2.58, BLACK, "-z");
  mirrors(kit, 0.93, 1.19, -0.92, BLACK, 0.19);
  kit.numberPlate(0.57, -2.635, -1);
  kit.numberPlate(0.75, 2.58, 1);
  return finish(kit, { hull: spec, wheelWidth: 0.26, head: { x: 0.76, y: 0.83, z: -2.6 }, tail: { x: 0.86, y: 0.9, z: 2.6 }, rim: 0xd0d5da });
}

/** Panel van: stub nose, tall blind sides, two small windows in the rear doors. */
function van(): TrafficShape {
  const kit = new Kit();
  const spec: HullSpec = {
    plan: [[-2.65, 0.76], [-2.58, 0.88], [-2.35, 0.95], [-1.9, 0.97], [2.55, 0.97], [2.64, 0.94]],
    top: [[-2.65, 0.82], [-2.55, 0.96], [-2.1, 1.12], [2.64, 1.14]],
    bottom: [[-2.65, 0.32], [-2.35, 0.25], [2.4, 0.25], [2.64, 0.34]],
    axles: [-1.75, 1.65],
    covered: [-1.9, 2.5],
    wheel: 0.345,
    arch: 0.405,
    shoulder: [1, 0.02],
  };
  const hull = new Hull(kit, spec);
  const cabin = new Cabin(kit, {
    line: [[-2.24, 1.06], [-1.42, 2.36], [2.55, 2.36], [2.63, 1.12]],
    half: [0.95, 0.88, 0.968],
    bevel: 0.07,
    front: [0.06, 0.7],
    rear: null,
    panes: [],
    paneHeight: [0, 1],
  });
  cabin.pane(0.09, 0.27, 0.05, 0.62, GLASS, 0, 0.006, 0.195);
  // The sliding door and its rail, the rear corners and the joint behind the cab.
  for (const z of [-0.82, 0.5]) cabin.seam(z, 0, 0.9);
  cabin.pane(0.57, 0.93, 0.1, 0.125, SEAM);
  cabin.screen(1, -0.005, 0.005, 0, 0.92, SEAM);
  for (const s of [-1, 1]) cabin.screen(1, s > 0 ? 0.12 : -0.72, s > 0 ? 0.72 : -0.12, 0.3, 0.72, GLASS);
  hull.seams([-1.24, -0.82, 0.5]);
  handles(hull, [-1.0, -0.76], 0.98, TRIM);
  hull.strip(-1.28, 1.2, 0.42, 0.52, PLASTIC, 0, 0.016);
  hull.band(-1, 0, 1.15, 0.33, 0.56, PLASTIC, 0.035);
  hull.band(-1, 0, 0.5, 0.63, 0.78, TRIM);
  hull.band(-1, 0.54, 0.9, 0.62, 0.8, HEAD);
  signals(hull, -1, 0.9, 1.04, 0.62, 0.8);
  kit.box(1.86, 0.16, 0.06, 0, 0.42, 2.665, PLASTIC, "-z");
  for (const s of [-1, 1]) {
    kit.plate(0.12, 0.34, s * 0.86, 0.9, 2.652, 1, TAIL);
    kit.plate(0.12, 0.12, s * 0.86, 0.66, 2.652, 1, s < 0 ? LEFT : RIGHT);
  }
  kit.box(0.02, 0.36, 0.04, 0.08, 1.04, 2.655, BLACK, "-z");
  mirrors(kit, 0.95, 1.3, -1.72, BLACK, 0.27);
  kit.numberPlate(0.45, -2.695, -1);
  kit.numberPlate(0.68, 2.652, 1);
  return finish(kit, { hull: spec, wheelWidth: 0.21, head: { x: 0.7, y: 0.71, z: -2.66 }, tail: { x: 0.86, y: 0.9, z: 2.66 }, rim: 0x8c949c });
}

/** City bus: a long box of windows, two glass doors on the kerb side, a lit destination board. */
function bus(kerb: number): TrafficShape {
  const kit = new Kit();
  const cream: Skin = [0xf3efe2, Kind.chrome];
  const spec: HullSpec = {
    plan: [[-4.7, 1.02], [-4.64, 1.14], [-4.45, 1.2], [4.5, 1.2], [4.66, 1.14], [4.7, 1.04]],
    top: [[-4.7, 1.1], [4.7, 1.1]],
    bottom: [[-4.7, 0.36], [-4.4, 0.3], [4.4, 0.3], [4.7, 0.4]],
    axles: [-2.45, 2.75],
    covered: [-4.4, 4.5],
    wheel: 0.48,
    arch: 0.56,
    shoulder: [1, 0],
    crown: 0,
  };
  const hull = new Hull(kit, spec);
  const front = -4.69;
  const back = 4.69;
  const window: Skin = [0x1c2935, Kind.room];
  const cabin = new Cabin(kit, {
    line: [[front + 0.06, 1.1], [-4.5, 2.93], [4.56, 2.93], [back - 0.02, 1.1]],
    half: [1.14, 1.1, 1.14],
    crown: 0.03,
    bevel: 0.09,
    front: [0, 0.74],
    rear: [0.36, 0.78],
    panes: [],
    paneHeight: [0, 1],
    roof: cream,
  });
  const along = (z: number): number => (z - (front + 0.06)) / (back - front - 0.08);
  // Windows, all but where the doors are.
  const doors = [[-4.3, -3.2], [-0.1, 1.2]] as const;
  for (const s of [-1, 1]) {
    for (const [z0, z1] of [[-4.3, -3.2], [-3.05, -1.7], [-1.58, -0.22], [-0.1, 1.2], [1.32, 2.64], [2.76, 4.2]] as const) {
      const door = s === kerb && doors.some((d) => d[0] === z0);
      cabin.pane(along(z0), along(z1), door ? 0 : 0.14, 0.76, window, s);
      if (!door) continue;
      hull.strip(z0, z1, 0.42, 1.1, window, s, 0.008);
      const middle = (z0 + z1) / 2;
      for (const z of [z0, middle, z1]) {
        cabin.pane(along(z - 0.03), along(z + 0.03), 0, 0.76, TRIM, s, 0.014);
        hull.strip(z - 0.03, z + 0.03, 0.4, 1.1, TRIM, s, 0.016);
      }
    }
  }
  // A cream line under the windows and along the roof, and the skirt.
  cabin.pane(0.002, 0.998, 0.8, 0.86, cream, 0, 0.005);
  hull.strip(-3.05, -0.22, 0.98, 1.04, cream);
  hull.strip(1.32, 4.5, 0.98, 1.04, cream);
  hull.band(-1, 0, 1.4, 0.34, 0.6, PLASTIC, 0.03);
  hull.band(1, 0, 1.35, 0.38, 0.62, PLASTIC, 0.03);
  // Destination board above the windscreen.
  cabin.screen(-1, -0.8, 0.8, 0.77, 0.93, BLACK, 0.01);
  kit.text("10", 0.19, 0.62, 2.665, -4.625, -1, [0xffa21a, Kind.sign]);
  kit.text("CITY", 0.19, -0.2, 2.665, -4.625, -1, [0xffa21a, Kind.sign]);
  // Cooling pack on the roof.
  kit.box(1.5, 0.1, 2.2, 0, 2.94, 1.6, cream, "-y");
  for (const s of [-1, 1]) {
    kit.plate(0.34, 0.17, s * 0.78, 0.76, -4.712, -1, HEAD);
    kit.plate(0.16, 0.36, s * 0.92, 1.05, 4.712, 1, TAIL);
    kit.plate(0.16, 0.14, s * 0.92, 0.77, 4.712, 1, s < 0 ? LEFT : RIGHT);
    kit.box(0.06, 0.34, 0.12, s * 1.16, 2.05, -4.68, BLACK);
    kit.box(0.06, 0.05, 0.3, s * 1.14, 2.24, -4.56, BLACK);
  }
  signals(hull, -1, 1.02, 1.2, 0.68, 0.84);
  kit.plate(1.1, 0.26, 0, 0.88, 4.708, 1, TRIM);
  kit.numberPlate(0.48, -4.735, -1, 0.5);
  kit.numberPlate(0.52, 4.735, 1, 0.5);
  return finish(kit, {
    hull: spec,
    wheelWidth: 0.28,
    head: { x: 0.78, y: 0.76, z: -4.73 },
    tail: { x: 0.92, y: 1.05, z: 4.73 },
    rim: 0xaeb5bc,
    livery: 0xe8432e,
  });
}

/** Cars keep to the left here (see TrafficRoads.ts), so a bus has its doors on the left. */
const KERB = -1;

const BUILDERS: Readonly<Record<string, () => TrafficShape>> = {
  micro,
  hatchback,
  sedan,
  estate,
  sports,
  suv,
  taxi,
  pickup,
  van,
  bus: () => bus(KERB),
};

/** The shapes, in the order of TRAFFIC_DESIGNS. */
export function buildShapes(): TrafficShape[] {
  return TRAFFIC_DESIGNS.map((d) => (BUILDERS[d.id] ?? sedan)());
}

/**
 * One wheel for all of them: radius 1, width 1, the axle along X, the outside towards +X. Black
 * tyre; the disc and its five spokes are `paint`, tinted by each car's rim colour.
 */
export function wheelGeometry(): THREE.BufferGeometry {
  const kit = new Kit();
  const rubber: Skin = [0x1b1b1d, Kind.matt];
  const sides = 12;
  const at = (i: number, r: number, x: number): V3 => {
    const a = (i / sides) * Math.PI * 2;
    return [x, Math.cos(a) * r, Math.sin(a) * r];
  };
  kit.next();
  for (let i = 0; i < sides; i += 1) {
    const out = at(i + 0.5, 1, 0);
    kit.quad(at(i, 1, -0.5), at(i + 1, 1, -0.5), at(i + 1, 1, 0.36), at(i, 1, 0.36), out, rubber);
    kit.quad(at(i, 1, 0.36), at(i + 1, 1, 0.36), at(i + 1, 0.9, 0.5), at(i, 0.9, 0.5), [1, out[1], out[2]], rubber);
    kit.quad(at(i, 0.9, 0.5), at(i + 1, 0.9, 0.5), at(i + 1, 0.66, 0.46), at(i, 0.66, 0.46), [1, 0, 0], rubber);
    kit.quad(at(i, 0.66, 0.46), at(i + 1, 0.66, 0.46), at(i + 1, 0.56, 0.42), at(i, 0.56, 0.42), [1, 0, 0], PAINT);
    kit.tri([0.3, 0, 0], at(i, 0.56, 0.3), at(i + 1, 0.56, 0.3), WELL);
  }
  kit.next();
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2;
    const spot = (r: number, across: number, x: number): V3 => [
      x,
      Math.cos(a) * r - Math.sin(a) * across,
      Math.sin(a) * r + Math.cos(a) * across,
    ];
    kit.quad(spot(0, -0.12, 0.46), spot(0, 0.12, 0.46), spot(0.6, 0.09, 0.42), spot(0.6, -0.09, 0.42), [1, 0, 0], PAINT);
  }
  return kit.geometry(0.7);
}
