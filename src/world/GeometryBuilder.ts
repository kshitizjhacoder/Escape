import * as THREE from "three";
import { type Collider, SOLID_BOTTOM_MAX, SOLID_MIN_HEIGHT } from "../physics/Collision";

/**
 * Which material a triangle is drawn with:
 * - `plain`: flat vertex colour (roofs, trims, signs, ground).
 * - `punched`: wall with punched windows (houses, flats, offices, sheds).
 * - `glass`: glass curtain wall with mullions (towers, shop fronts).
 * - `leaf`: foliage (tree crowns, palm fronds).
 * - `bark`: bark and painted metal (tree trunks, lamp posts).
 * - `glow`: lamp bulbs, which light up at night.
 * - `grass`: lawns, park grass and grass verges (only in residential blocks and parks).
 */
export type Surface = "plain" | "punched" | "glass" | "leaf" | "bark" | "glow" | "grass";
export const SURFACES: readonly Surface[] = ["plain", "punched", "glass", "leaf", "bark", "glow", "grass"];

/**
 * A repeating texture on a part: one texture tile per `cellWidth` × `floorHeight` metres.
 * For walls that is one window bay of one floor.
 */
export interface Facade {
  readonly surface: Exclude<Surface, "plain">;
  readonly cellWidth: number;
  readonly floorHeight: number;
}

/** Where one part's vertices lie in each surface: [first, end) vertex indices (empty if first equals end). */
export type VertexRanges = Readonly<Record<Surface, readonly [number, number]>>;

type V3 = readonly [number, number, number];
type UV = readonly [number, number];

interface Buffers {
  position: number[];
  normal: number[];
  color: number[];
  uv: number[];
}

const NO_UV: UV = [0, 0];

/**
 * Builds low-poly geometry (boxes, roofs, cylinders) straight into vertex arrays, one array set
 * per surface. A whole city block becomes at most three meshes (one per surface), so the city
 * costs a few draw calls per block instead of one per part.
 *
 * Parts are given in a building's local frame (footprint centred on the origin, ground at y = 0,
 * front facing +Z). `place` sets where that frame sits and which way it faces.
 * Bottom faces are never emitted: everything stands on the ground.
 */
export class GeometryBuilder {
  /** Brightness multiplier applied to every colour, so the same design varies a little. */
  shade = 1;

  /**
   * Solid outlines (seen from above) of the parts the car can hit, in the same coordinates as
   * the vertices. Parts too low to matter or high enough to drive under are left out.
   */
  readonly colliders: Collider[] = [];

  /** When false, parts are drawn but not recorded as solid (their outline is added elsewhere). */
  collide = true;

  /**
   * Where each street tree or lamp of a block lies in the vertex arrays, in the order they were
   * built (filled by `buildBlockGeometry`), so one can be moved later, e.g. knocked over.
   */
  readonly furnitureRanges: VertexRanges[] = [];

  private readonly buffers: Record<Surface, Buffers> = {
    plain: emptyBuffers(),
    punched: emptyBuffers(),
    glass: emptyBuffers(),
    leaf: emptyBuffers(),
    bark: emptyBuffers(),
    glow: emptyBuffers(),
    grass: emptyBuffers(),
  };
  private ox = 0;
  private oy = 0;
  private oz = 0;
  private cos = 1;
  private sin = 0;
  private readonly colour = new THREE.Color();
  private r = 1;
  private g = 1;
  private b = 1;

  /**
   * Put the following parts at (x, y, z), turned by `rotY` radians about the vertical axis,
   * matching `Object3D.rotation.y`: local +Z then points along (sin rotY, 0, cos rotY).
   */
  place(x: number, y: number, z: number, rotY: number): this {
    this.ox = x;
    this.oy = y;
    this.oz = z;
    this.cos = Math.cos(rotY);
    this.sin = Math.sin(rotY);
    return this;
  }

  /** A box standing on `y0`: `w` across (X), `h` tall, `d` deep (Z). Windows on its sides if a facade is given. */
  box(cx: number, y0: number, cz: number, w: number, h: number, d: number, hex: number, facade?: Facade): void {
    const x0 = cx - w / 2;
    const x1 = cx + w / 2;
    const z0 = cz - d / 2;
    const z1 = cz + d / 2;
    const y1 = y0 + h;
    const p = (x: number, y: number, z: number): V3 => this.point(x, y, z);

    if (this.isSolid(y0, h)) {
      const corners = [p(x0, 0, z0), p(x1, 0, z0), p(x1, 0, z1), p(x0, 0, z1)];
      this.colliders.push({
        kind: "box",
        minX: Math.min(...corners.map((c) => c[0])),
        maxX: Math.max(...corners.map((c) => c[0])),
        minZ: Math.min(...corners.map((c) => c[2])),
        maxZ: Math.max(...corners.map((c) => c[2])),
      });
    }

    this.setColour(hex);
    const side: Surface = facade ? facade.surface : "plain";
    const reps = (width: number): [number, number] =>
      facade
        ? [Math.max(1, Math.round(width / facade.cellWidth)), Math.max(1, Math.round(h / facade.floorHeight))]
        : [0, 0];

    const [uw, vw] = reps(w);
    const [ud, vd] = reps(d);
    this.quad(side, p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1), uw, vw); // front (+Z)
    this.quad(side, p(x1, y0, z0), p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0), uw, vw); // back (-Z)
    this.quad(side, p(x1, y0, z1), p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1), ud, vd); // right (+X)
    this.quad(side, p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), p(x0, y1, z0), ud, vd); // left (-X)

    // A building's top is a plain roof, a little darker than the walls. Other textures carry on over the top.
    if (facade?.surface === "punched" || facade?.surface === "glass") {
      this.setColour(hex, 0.78);
      this.quad("plain", p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0), 0, 0);
    } else {
      this.quad(side, p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0), uw, ud);
    }
  }

  /** A pitched roof on `y0`, `h` tall. The ridge runs along X (gable ends face ±X) or along Z (gable ends face ±Z). */
  gable(cx: number, y0: number, cz: number, w: number, d: number, h: number, hex: number, ridge: "x" | "z" = "x"): void {
    this.setColour(hex);
    const yr = y0 + h;
    if (ridge === "x") {
      const x0 = cx - w / 2;
      const x1 = cx + w / 2;
      const z0 = cz - d / 2;
      const z1 = cz + d / 2;
      const p = (x: number, y: number, z: number): V3 => this.point(x, y, z);
      this.quad("plain", p(x0, y0, z1), p(x1, y0, z1), p(x1, yr, cz), p(x0, yr, cz), 0, 0);
      this.quad("plain", p(x1, y0, z0), p(x0, y0, z0), p(x0, yr, cz), p(x1, yr, cz), 0, 0);
      this.tri("plain", p(x1, y0, z1), p(x1, y0, z0), p(x1, yr, cz));
      this.tri("plain", p(x0, y0, z0), p(x0, y0, z1), p(x0, yr, cz));
    } else {
      const x0 = cx - w / 2;
      const x1 = cx + w / 2;
      const z0 = cz - d / 2;
      const z1 = cz + d / 2;
      const p = (x: number, y: number, z: number): V3 => this.point(x, y, z);
      this.quad("plain", p(x1, y0, z1), p(x1, y0, z0), p(cx, yr, z0), p(cx, yr, z1), 0, 0);
      this.quad("plain", p(x0, y0, z0), p(x0, y0, z1), p(cx, yr, z1), p(cx, yr, z0), 0, 0);
      this.tri("plain", p(x0, y0, z1), p(x1, y0, z1), p(cx, yr, z1));
      this.tri("plain", p(x1, y0, z0), p(x0, y0, z0), p(cx, yr, z0));
    }
  }

  /** A four-sided pyramid roof on `y0`, `h` tall. */
  pyramid(cx: number, y0: number, cz: number, w: number, d: number, h: number, hex: number): void {
    this.setColour(hex);
    const x0 = cx - w / 2;
    const x1 = cx + w / 2;
    const z0 = cz - d / 2;
    const z1 = cz + d / 2;
    const p = (x: number, y: number, z: number): V3 => this.point(x, y, z);
    const apex = p(cx, y0 + h, cz);
    this.tri("plain", p(x0, y0, z1), p(x1, y0, z1), apex);
    this.tri("plain", p(x1, y0, z1), p(x1, y0, z0), apex);
    this.tri("plain", p(x1, y0, z0), p(x0, y0, z0), apex);
    this.tri("plain", p(x0, y0, z0), p(x0, y0, z1), apex);
  }

  /** A faceted cylinder (or cone, if `rTop` is 0) standing on `y0`. A texture wraps round it if given. */
  cylinder(
    cx: number,
    y0: number,
    cz: number,
    rBottom: number,
    rTop: number,
    h: number,
    hex: number,
    segments = 10,
    facade?: Facade,
  ): void {
    if (this.isSolid(y0, h)) {
      const [x, , z] = this.point(cx, 0, cz);
      this.colliders.push({ kind: "circle", x, z, r: Math.max(rBottom, rTop) });
    }
    this.setColour(hex);
    const y1 = y0 + h;
    const ring = (r: number, y: number, i: number): V3 => {
      const a = (i / segments) * Math.PI * 2;
      return this.point(cx + r * Math.sin(a), y, cz + r * Math.cos(a));
    };
    const top = this.point(cx, y1, cz);
    const s: Surface = facade ? facade.surface : "plain";
    // Texture repeats: round the widest ring, and up the side (measured along the slope).
    const around = facade ? Math.max(1, Math.round((2 * Math.PI * Math.max(rBottom, rTop)) / facade.cellWidth)) : 0;
    const up = facade ? Math.max(1, Math.round(Math.hypot(h, rBottom - rTop) / facade.floorHeight)) : 0;
    for (let i = 0; i < segments; i += 1) {
      const bl = ring(rBottom, y0, i);
      const br = ring(rBottom, y0, i + 1);
      const u0 = (i / segments) * around;
      const u1 = ((i + 1) / segments) * around;
      if (rTop > 0) {
        const tr = ring(rTop, y1, i + 1);
        const tl = ring(rTop, y1, i);
        this.tri(s, bl, br, tr, [u0, 0], [u1, 0], [u1, up]);
        this.tri(s, bl, tr, tl, [u0, 0], [u1, up], [u0, up]);
        this.tri(s, top, tl, tr, [(u0 + u1) / 2, up + 0.5], [u0, up], [u1, up]);
      } else {
        this.tri(s, bl, br, top, [u0, 0], [u1, 0], [(u0 + u1) / 2, up]);
      }
    }
  }

  /** How many vertices each surface has so far. Take one before and one after a part to know where it lies. */
  mark(): Record<Surface, number> {
    const counts = {} as Record<Surface, number>;
    for (const s of SURFACES) counts[s] = this.vertexCount(s);
    return counts;
  }

  /** The vertices written per surface since `start` (a `mark()`), as [first, end) vertex indices. */
  rangesSince(start: Readonly<Record<Surface, number>>): VertexRanges {
    const ranges = {} as Record<Surface, readonly [number, number]>;
    for (const s of SURFACES) ranges[s] = [start[s], this.vertexCount(s)];
    return ranges;
  }

  /** Number of vertices written for a surface (three per triangle). */
  vertexCount(surface: Surface): number {
    return this.buffers[surface].position.length / 3;
  }

  /** Raw vertex positions of a surface, for tests. */
  positions(surface: Surface): readonly number[] {
    return this.buffers[surface].position;
  }

  /** Raw normals of a surface, for tests. */
  normals(surface: Surface): readonly number[] {
    return this.buffers[surface].normal;
  }

  /** Raw texture coordinates of a surface, for tests. */
  uvs(surface: Surface): readonly number[] {
    return this.buffers[surface].uv;
  }

  /** Smallest box holding every vertex written so far, or null if nothing was written. */
  bounds(): { min: V3; max: V3 } | null {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (const s of SURFACES) {
      const pos = this.buffers[s].position;
      for (let i = 0; i < pos.length; i += 3) {
        any = true;
        for (let k = 0; k < 3; k += 1) {
          const v = pos[i + k] as number;
          if (v < (min[k] as number)) min[k] = v;
          if (v > (max[k] as number)) max[k] = v;
        }
      }
    }
    return any ? { min: min as unknown as V3, max: max as unknown as V3 } : null;
  }

  /** The finished geometry of one surface, or null if that surface has no triangles. */
  toGeometry(surface: Surface): THREE.BufferGeometry | null {
    const data = this.buffers[surface];
    if (data.position.length === 0) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(data.position, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(data.normal, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(data.color, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(data.uv, 2));
    geometry.computeBoundingSphere();
    return geometry;
  }

  /** True for parts the car can hit: tall enough, and starting low enough. */
  private isSolid(y0: number, h: number): boolean {
    return this.collide && h >= SOLID_MIN_HEIGHT && this.oy + y0 < SOLID_BOTTOM_MAX;
  }

  private point(x: number, y: number, z: number): V3 {
    return [this.ox + x * this.cos + z * this.sin, this.oy + y, this.oz - x * this.sin + z * this.cos];
  }

  private setColour(hex: number, extra = 1): void {
    // THREE.Color converts the sRGB hex value to the linear values vertex colours expect.
    this.colour.setHex(hex);
    const k = this.shade * extra;
    this.r = Math.min(1, this.colour.r * k);
    this.g = Math.min(1, this.colour.g * k);
    this.b = Math.min(1, this.colour.b * k);
  }

  /** Bottom-left, bottom-right, top-right, top-left, counter-clockwise seen from outside. */
  private quad(s: Surface, bl: V3, br: V3, tr: V3, tl: V3, u: number, v: number): void {
    this.tri(s, bl, br, tr, [0, 0], [u, 0], [u, v]);
    this.tri(s, bl, tr, tl, [0, 0], [u, v], [0, v]);
  }

  /** One triangle, counter-clockwise seen from outside. The flat normal comes from the winding. */
  private tri(s: Surface, a: V3, b: V3, c: V3, ua: UV = NO_UV, ub: UV = NO_UV, uc: UV = NO_UV): void {
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const ez = b[2] - a[2];
    const fx = c[0] - a[0];
    const fy = c[1] - a[1];
    const fz = c[2] - a[2];
    let nx = ey * fz - ez * fy;
    let ny = ez * fx - ex * fz;
    let nz = ex * fy - ey * fx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    const out = this.buffers[s];
    for (const [p, uv] of [
      [a, ua],
      [b, ub],
      [c, uc],
    ] as const) {
      out.position.push(p[0], p[1], p[2]);
      out.normal.push(nx, ny, nz);
      out.color.push(this.r, this.g, this.b);
      out.uv.push(uv[0], uv[1]);
    }
  }
}

function emptyBuffers(): Buffers {
  return { position: [], normal: [], color: [], uv: [] };
}
