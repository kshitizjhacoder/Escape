import type { Zone } from "./BuildingDesigns";
import type { Facade, GeometryBuilder } from "./GeometryBuilder";
import { between, hash3, seededRandom } from "./Random";

/** Texture tiles: leaves repeat every metre, bark and paint every 0.8 m. */
const LEAF: Facade = { surface: "leaf", cellWidth: 1, floorHeight: 1 };
const BARK: Facade = { surface: "bark", cellWidth: 0.8, floorHeight: 0.8 };
const GLOW: Facade = { surface: "glow", cellWidth: 1, floorHeight: 1 };

export type TreeKind = "oak" | "pine" | "poplar" | "birch" | "blossom" | "palm";
export type LampKind = "classic" | "twin" | "heritage" | "modern";

/**
 * Where a piece is built: its base point (block-local metres), the turn that points its local
 * +Z at the street, and a size factor.
 */
export interface Placement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly size: number;
}

export interface FurnitureDesign {
  readonly name: string;
  /** Solid radius at the base, in metres at size 1. */
  readonly radius: number;
  /** Size range for this design. */
  readonly sizes: readonly [number, number];
  build(b: GeometryBuilder, at: Placement): void;
}

/** Moves the builder to a point offset from the placement, in the placement's own frame. */
function at(b: GeometryBuilder, p: Placement, dx = 0, dz = 0, extraTurn = 0): GeometryBuilder {
  const c = Math.cos(p.rotY);
  const s = Math.sin(p.rotY);
  return b.place(p.x + dx * c + dz * s, p.y, p.z - dx * s + dz * c, p.rotY + extraTurn);
}

export const TREES: Record<TreeKind, FurnitureDesign> = {
  oak: {
    name: "Round oak",
    radius: 0.2,
    sizes: [0.8, 1.3],
    build(b, p) {
      const s = p.size;
      at(b, p);
      b.cylinder(0, 0, 0, 0.2 * s, 0.14 * s, 2.3 * s, 0x5a3f2a, 7, BARK);
      b.cylinder(0, 1.9 * s, 0, 1.1 * s, 1.6 * s, 1.0 * s, 0x3f9a2a, 8, LEAF);
      b.cylinder(0, 2.9 * s, 0, 1.6 * s, 1.25 * s, 0.9 * s, 0x48a531, 8, LEAF);
      b.cylinder(0, 3.8 * s, 0, 1.25 * s, 0, 1.0 * s, 0x55b03a, 8, LEAF);
    },
  },
  pine: {
    name: "Pine",
    radius: 0.18,
    sizes: [0.85, 1.4],
    build(b, p) {
      const s = p.size;
      at(b, p);
      b.cylinder(0, 0, 0, 0.17 * s, 0.12 * s, 2.0 * s, 0x4e3524, 6, BARK);
      b.cylinder(0, 1.7 * s, 0, 1.4 * s, 0, 2.0 * s, 0x22703a, 8, LEAF);
      b.cylinder(0, 2.9 * s, 0, 1.1 * s, 0, 1.8 * s, 0x287c3f, 8, LEAF);
      b.cylinder(0, 4.0 * s, 0, 0.75 * s, 0, 1.6 * s, 0x2f8845, 8, LEAF);
    },
  },
  poplar: {
    name: "Poplar",
    radius: 0.16,
    sizes: [0.9, 1.35],
    build(b, p) {
      const s = p.size;
      at(b, p);
      b.cylinder(0, 0, 0, 0.16 * s, 0.11 * s, 2.0 * s, 0x6b5a45, 6, BARK);
      b.cylinder(0, 1.5 * s, 0, 0.55 * s, 0.85 * s, 2.0 * s, 0x55a832, 7, LEAF);
      b.cylinder(0, 3.5 * s, 0, 0.85 * s, 0.6 * s, 2.2 * s, 0x62b33a, 7, LEAF);
      b.cylinder(0, 5.7 * s, 0, 0.6 * s, 0, 1.5 * s, 0x6fbd42, 7, LEAF);
    },
  },
  birch: {
    name: "Silver birch",
    radius: 0.14,
    sizes: [0.85, 1.25],
    build(b, p) {
      const s = p.size;
      at(b, p);
      // White trunk; the bark texture adds the dark cracks.
      b.cylinder(0, 0, 0, 0.14 * s, 0.09 * s, 3.4 * s, 0xe9e5da, 6, BARK);
      b.cylinder(0.25 * s, 2.6 * s, 0.1 * s, 0.7 * s, 1.0 * s, 0.9 * s, 0x8acb4e, 7, LEAF);
      b.cylinder(-0.2 * s, 3.2 * s, -0.15 * s, 1.0 * s, 0.75 * s, 1.0 * s, 0x98d45a, 7, LEAF);
      b.cylinder(0, 4.2 * s, 0, 0.75 * s, 0, 0.9 * s, 0xa6dc66, 7, LEAF);
    },
  },
  blossom: {
    name: "Cherry blossom",
    radius: 0.17,
    sizes: [0.75, 1.15],
    build(b, p) {
      const s = p.size;
      at(b, p);
      b.cylinder(0, 0, 0, 0.17 * s, 0.12 * s, 1.9 * s, 0x47302a, 6, BARK);
      b.cylinder(0, 1.7 * s, 0, 1.3 * s, 2.0 * s, 0.8 * s, 0xf08fb8, 8, LEAF);
      b.cylinder(0, 2.5 * s, 0, 2.0 * s, 1.5 * s, 0.7 * s, 0xf7a6c8, 8, LEAF);
      b.cylinder(0, 3.2 * s, 0, 1.5 * s, 0, 0.6 * s, 0xfcc0d8, 8, LEAF);
    },
  },
  palm: {
    name: "Palm",
    radius: 0.2,
    sizes: [0.85, 1.2],
    build(b, p) {
      const s = p.size;
      const top = 5.6 * s;
      at(b, p);
      b.cylinder(0, 0, 0, 0.21 * s, 0.13 * s, top, 0x8a7356, 7, BARK);
      b.cylinder(0, top - 0.1, 0, 0.32 * s, 0.1 * s, 0.45 * s, 0x5c4a33, 6, BARK);
      // Seven fronds round the top, each a flat leaf drooping at its outer end.
      for (let k = 0; k < 7; k += 1) {
        const a = (k / 7) * Math.PI * 2;
        const ax = Math.sin(a);
        const az = Math.cos(a);
        at(b, p, ax * 1.0 * s, az * 1.0 * s, a);
        b.box(0, top + 0.15 * s, 0, 0.55 * s, 0.06, 1.9 * s, 0x3aa83a, LEAF);
        at(b, p, ax * 2.35 * s, az * 2.35 * s, a);
        b.box(0, top - 0.3 * s, 0, 0.42 * s, 0.06, 0.95 * s, 0x45b444, LEAF);
      }
      at(b, p);
      b.cylinder(0, top + 0.2 * s, 0, 0.45 * s, 0, 0.6 * s, 0x40a83c, 6, LEAF);
    },
  },
};

export const LAMPS: Record<LampKind, FurnitureDesign> = {
  classic: {
    name: "Classic arm lamp",
    radius: 0.12,
    sizes: [0.9, 1.1],
    build(b, p) {
      const s = p.size;
      at(b, p);
      b.cylinder(0, 0, 0, 0.1, 0.07, 6.5 * s, 0x59606a, 6, BARK);
      b.box(0, 6.3 * s, 0.8, 0.12, 0.12, 1.6, 0x59606a, BARK);
      b.box(0, 6.18 * s, 1.5, 0.4, 0.14, 0.65, 0x3f454c);
      b.box(0, 6.1 * s, 1.5, 0.32, 0.08, 0.55, 0xfff1c0, GLOW);
    },
  },
  twin: {
    name: "Twin-head boulevard lamp",
    radius: 0.14,
    sizes: [0.95, 1.15],
    build(b, p) {
      const s = p.size;
      const h = 8.2 * s;
      at(b, p);
      b.cylinder(0, 0, 0, 0.13, 0.08, h, 0x7d868f, 7, BARK);
      // A cross bar along the street with a head at each end, both leaning over the road.
      b.box(0, h - 0.2, 0.35, 2.6, 0.1, 0.1, 0x7d868f, BARK);
      for (const x of [-1.25, 1.25]) {
        b.box(x, h - 0.2, 0.75, 0.1, 0.1, 0.8, 0x7d868f, BARK);
        b.box(x, h - 0.32, 1.25, 0.34, 0.13, 0.6, 0x464d55);
        b.box(x, h - 0.4, 1.25, 0.28, 0.08, 0.5, 0xfff6d8, GLOW);
      }
    },
  },
  heritage: {
    name: "Heritage lantern",
    radius: 0.22,
    sizes: [0.9, 1.1],
    build(b, p) {
      const s = p.size;
      const h = 3.8 * s;
      at(b, p);
      b.cylinder(0, 0, 0, 0.22, 0.17, 0.7, 0x2d4a3b, 8, BARK);
      b.cylinder(0, 0.7, 0, 0.09, 0.07, h - 0.7, 0x2d4a3b, 8, BARK);
      b.box(0, h, 0, 0.3, 0.06, 0.3, 0x24382d);
      b.box(0, h + 0.06, 0, 0.32, 0.45, 0.32, 0xffe0a0, GLOW);
      b.pyramid(0, h + 0.51, 0, 0.44, 0.44, 0.3, 0x24382d);
      b.cylinder(0, h + 0.8, 0, 0.04, 0, 0.15, 0xb08a3e, 5);
    },
  },
  modern: {
    name: "Modern LED lamp",
    radius: 0.12,
    sizes: [0.95, 1.2],
    build(b, p) {
      const s = p.size;
      const h = 9 * s;
      at(b, p);
      b.cylinder(0, 0, 0, 0.11, 0.06, h, 0xa4adb6, 6, BARK);
      b.box(0, h - 0.1, 1.2, 0.08, 0.08, 2.4, 0xa4adb6, BARK);
      b.box(0, h - 0.18, 2.2, 0.3, 0.06, 0.9, 0x30353b);
      b.box(0, h - 0.23, 2.2, 0.24, 0.04, 0.8, 0xeef6ff, GLOW);
    },
  },
};

/** How often each kind is planted in each district (weights). */
const TREE_MIX: Record<Zone, readonly (readonly [TreeKind, number])[]> = {
  residential: [
    ["oak", 3],
    ["birch", 2],
    ["blossom", 2],
    ["pine", 1.5],
    ["poplar", 1.5],
  ],
  commercial: [
    ["palm", 3],
    ["poplar", 3],
    ["oak", 2],
    ["blossom", 2],
  ],
  industrial: [
    ["pine", 4],
    ["poplar", 3],
    ["oak", 3],
  ],
};

const LAMP_MIX: Record<Zone, readonly (readonly [LampKind, number])[]> = {
  residential: [
    ["heritage", 1],
    ["classic", 1],
  ],
  commercial: [
    ["modern", 5],
    ["twin", 3],
    ["heritage", 2],
  ],
  industrial: [
    ["classic", 6],
    ["modern", 4],
  ],
};

function weighted<T>(random: () => number, mix: readonly (readonly [T, number])[]): T {
  const total = mix.reduce((sum, [, w]) => sum + w, 0);
  let r = random() * total;
  for (const [item, w] of mix) {
    r -= w;
    if (r < 0) return item;
  }
  return (mix[mix.length - 1] as readonly [T, number])[0];
}

/** Which tree and which lamp line one side of a block. A street side is planted with one kind of each. */
export interface SidePlanting {
  readonly tree: TreeKind;
  readonly lamp: LampKind;
  readonly lampSize: number;
}

/** The planting of a block's four sides, the same every time for the same block. */
export function plantingFor(seed: number, bi: number, bj: number, zone: Zone): SidePlanting[] {
  const random = seededRandom(hash3(seed ^ 0x51ee7, bi, bj));
  const sides: SidePlanting[] = [];
  for (let i = 0; i < 4; i += 1) {
    const lamp = weighted(random, LAMP_MIX[zone]);
    const [lo, hi] = LAMPS[lamp].sizes;
    sides.push({ tree: weighted(random, TREE_MIX[zone]), lamp, lampSize: between(random, lo, hi) });
  }
  return sides;
}

/** Size of one tree, so trees of the same kind along a street still differ. */
export function treeSize(random: () => number, kind: TreeKind): number {
  const [lo, hi] = TREES[kind].sizes;
  return between(random, lo, hi);
}
