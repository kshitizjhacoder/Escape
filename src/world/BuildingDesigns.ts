import type { Facade, GeometryBuilder } from "./GeometryBuilder";
import { between, intBetween, pick } from "./Random";

/** City districts. Each design says which districts it can appear in. */
export type Zone = "residential" | "commercial" | "industrial";
export const ZONES: readonly Zone[] = ["residential", "commercial", "industrial"];

/** What a design gets when it builds one building. */
export interface BuildContext {
  readonly b: GeometryBuilder;
  /** Frontage along the street, in metres (local X). */
  readonly w: number;
  /** Depth away from the street, in metres (local Z; the front is at +d/2). */
  readonly d: number;
  readonly random: () => number;
}

/**
 * One of the 25 building designs. A design builds inside its footprint only:
 * x from -w/2 to w/2, z from -d/2 to d/2, standing on y = 0, front facing +Z (the street).
 * Every call gets a random size inside `width` × `depth`, random colours and heights, so the
 * same design looks different each time it appears.
 */
export interface BuildingDesign {
  readonly id: number;
  readonly name: string;
  readonly zones: readonly Zone[];
  /** Frontage range in metres, [min, max]. */
  readonly width: readonly [number, number];
  /** Depth range in metres, [min, max]. */
  readonly depth: readonly [number, number];
  build(context: BuildContext): void;
}

/** Window patterns. Sizes are one window bay by one floor, in metres. */
export const FACADES = {
  house: { surface: "punched", cellWidth: 2.8, floorHeight: 3.0 },
  flat: { surface: "punched", cellWidth: 3.2, floorHeight: 3.0 },
  office: { surface: "punched", cellWidth: 2.2, floorHeight: 3.6 },
  tower: { surface: "glass", cellWidth: 1.8, floorHeight: 3.6 },
  shop: { surface: "glass", cellWidth: 3.5, floorHeight: 4.5 },
  industrial: { surface: "punched", cellWidth: 6, floorHeight: 8 },
} as const satisfies Record<string, Facade>;

// Palettes (sRGB hex). Cheerful pastels and saturated colours; walls are light enough that the
// facade textures (which darken them) still leave them bright in the sun.
const HOUSE_WALLS = [
  0xf6e7c1, 0xe8956b, 0xa8dcc0, 0x9cc9ea, 0xf0c75e, 0xf2957f, 0xc9b6e8, 0xf7c59f, 0xfbe28f, 0xb9d99a,
];
const ROOFS = [0xb5402f, 0x2f7f84, 0x3f5f9a, 0xc0633a, 0x3d7b4a, 0x7a3b62];
const FLAT_WALLS = [0xd9825b, 0x6cc0b8, 0xe8b84a, 0xee8a72, 0xc0604a, 0x8cc0e6, 0xf1e2bf, 0x9fd6b5, 0xf4a582];
const OFFICE_WALLS = [0x8fbfe6, 0x76c2b8, 0xf0e4c8, 0xeac98a, 0xe9967a, 0xa9dbe0, 0xd2b8e6];
const GLASS_TINTS = [0x8fd3f0, 0x7fc8e0, 0x9fe0c8, 0x8bb8f5, 0xb0e4f5, 0x7ad6c4, 0xc0b8f5];
const INDUSTRIAL_WALLS = [0xd4a77c, 0x8fb6c9, 0xcc8460, 0xa2c48f, 0xe0c690, 0x86a8d4];
const STONES = [0xf5e4c3, 0xedd5ae, 0xfaedd6];
const AWNINGS = [0xe63946, 0x2a9d8f, 0xf4a261, 0x3f7fe0, 0xffc93c, 0x8e5bd6, 0x3fb56a, 0xff7aa2];
const SIGNS = [0xe63946, 0x1d7fe0, 0xffc300, 0x20a86a, 0xff6b1a, 0xd63384];
const MALL_WALLS = [0xfaf1e0, 0xf6d6c2, 0xd6eef4];
const TRIM = 0xf3ede0;
const CONCRETE = 0xd2cabb;
const WHITE = 0xfbf9f3;
const DOOR = 0x7a3a24;
const BRICK = 0xb9553e;
const STEEL = 0x9aa6b2;
const RAIL = 0xe2eef5;
const ROOF_METAL = 0x6f8fa8;
const BLACK = 0x23262b;
const RED = 0xe0302f;

/** All 25 designs, in a fixed order. `id` is the position in this list plus one. */
export const BUILDING_DESIGNS: readonly BuildingDesign[] = [
  {
    id: 1,
    name: "Cottage",
    zones: ["residential"],
    width: [9, 12],
    depth: [8, 11],
    build: ({ b, w, d, random: r }) => {
      const bd = d - 2.5;
      const cz = -0.75;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, 3.2, bd, pick(r, HOUSE_WALLS), FACADES.house);
      b.pyramid(0, 3.2, cz, w - 0.4, bd + 0.6, 2.4, pick(r, ROOFS));
      b.box((w - 1) / 4, 3.2, cz - bd / 6, 0.6, 3.4, 0.6, BRICK);
      b.box(0, 0, front + 0.05, 1, 2.1, 0.1, DOOR);
      b.box(0, 0, front + 0.5, 1.6, 0.2, 0.8, CONCRETE);
    },
  },
  {
    id: 2,
    name: "Two-storey house",
    zones: ["residential"],
    width: [10, 13],
    depth: [9, 12],
    build: ({ b, w, d, random: r }) => {
      const bd = d - 2;
      const cz = -0.5;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, 6, bd, pick(r, HOUSE_WALLS), FACADES.house);
      b.gable(0, 6, cz, w - 0.4, bd + 0.6, 2.8, pick(r, ROOFS), "x");
      b.box(0, 2.7, front + 0.7, 3, 0.15, 1.4, WHITE);
      for (const s of [-1, 1]) b.box(s * 1.3, 0, front + 1.25, 0.15, 2.7, 0.15, WHITE);
      b.box(0, 0, front + 0.05, 1, 2.1, 0.1, DOOR);
    },
  },
  {
    id: 3,
    name: "Terraced row",
    zones: ["residential"],
    width: [18, 26],
    depth: [9, 11],
    build: ({ b, w, d, random: r }) => {
      const n = w < 22 ? 3 : 4;
      const uw = w / n;
      const bd = d - 1.5;
      const cz = -0.25;
      const front = cz + bd / 2;
      const roof = pick(r, ROOFS);
      for (let i = 0; i < n; i += 1) {
        const x = -w / 2 + uw * (i + 0.5);
        b.box(x, 0, cz, uw, 6.5, bd, pick(r, HOUSE_WALLS), FACADES.house);
        b.gable(x, 6.5, cz, uw, bd + 0.6, 2.2, roof, "x");
        b.box(x - uw * 0.25, 0, front + 0.05, 1, 2.1, 0.1, DOOR);
      }
    },
  },
  {
    id: 4,
    name: "Bungalow with garage",
    zones: ["residential"],
    width: [14, 18],
    depth: [10, 13],
    build: ({ b, w, d, random: r }) => {
      const wall = pick(r, HOUSE_WALLS);
      const mw = w * 0.6;
      const mx = -w / 2 + mw / 2;
      const bd = d - 2;
      const cz = -0.5;
      const front = cz + bd / 2;
      b.box(mx, 0, cz, mw - 0.6, 3.4, bd, wall, FACADES.house);
      b.gable(mx, 3.4, cz, mw, bd + 0.6, 2.2, pick(r, ROOFS), "x");
      b.box(mx, 0, front + 0.05, 1, 2.1, 0.1, DOOR);
      const gw = w - mw - 0.6;
      const gx = w / 2 - 0.3 - gw / 2;
      const gd = d - 3;
      const gcz = -1;
      b.box(gx, 0, gcz, gw, 2.8, gd, wall);
      b.box(gx, 2.8, gcz, gw + 0.2, 0.25, gd + 0.2, TRIM);
      b.box(gx, 0, gcz + gd / 2 + 0.05, gw * 0.75, 2.3, 0.1, 0xd8d8d0);
    },
  },
  {
    id: 5,
    name: "Walk-up flats",
    zones: ["residential"],
    width: [16, 22],
    depth: [12, 16],
    build: ({ b, w, d, random: r }) => {
      const h = 3 * intBetween(r, 3, 5);
      const bd = d - 2;
      const cz = -0.5;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, h, bd, pick(r, FLAT_WALLS), FACADES.flat);
      b.box(0, h, cz, w - 0.6, 0.6, bd + 0.4, TRIM);
      b.box(0, 3, front + 0.5, 3, 0.2, 1, TRIM);
      b.box(0, 0, front + 0.05, 1.4, 2.4, 0.1, DOOR);
    },
  },
  {
    id: 6,
    name: "Balcony apartments",
    zones: ["residential", "commercial"],
    width: [18, 24],
    depth: [14, 18],
    build: ({ b, w, d, random: r }) => {
      const floors = intBetween(r, 6, 9);
      const h = 3 * floors;
      const bd = d - 2.2;
      const cz = -0.6;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, h, bd, pick(r, FLAT_WALLS), FACADES.flat);
      const cols = Math.max(2, Math.floor((w - 2) / 4.5));
      const spacing = (w - 2) / cols;
      for (let f = 1; f < floors; f += 1) {
        for (let c = 0; c < cols; c += 1) {
          const x = -(w - 2) / 2 + spacing * (c + 0.5);
          b.box(x, 3 * f, front + 0.6, 2.6, 0.15, 1.2, CONCRETE);
          b.box(x, 3 * f + 0.15, front + 1.16, 2.6, 0.9, 0.08, RAIL);
        }
      }
      b.box((w - 1) / 4, h, cz, 3, 2.2, 3, TRIM);
    },
  },
  {
    id: 7,
    name: "Apartment with water tank",
    zones: ["residential"],
    width: [14, 20],
    depth: [12, 16],
    build: ({ b, w, d, random: r }) => {
      const h = 3 * intBetween(r, 4, 6);
      b.box(0, 0, 0, w - 1, h, d - 1, pick(r, FLAT_WALLS), FACADES.flat);
      b.box(0, h, 0, w - 0.6, 0.5, d - 0.6, TRIM);
      const tx = -(w - 1) / 4;
      const tz = -(d - 1) / 6;
      const top = h + 0.5;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(tx + sx * 0.9, top, tz + sz * 0.9, 0.2, 1.5, 0.2, STEEL);
      b.cylinder(tx, top + 1.5, tz, 1.3, 1.3, 2.2, 0x6b5a4a, 10);
      b.cylinder(tx, top + 3.7, tz, 1.35, 0.1, 0.6, 0x6b5a4a, 10);
      b.box(0, 0, (d - 1) / 2 + 0.05, 1.4, 2.4, 0.1, DOOR);
    },
  },
  {
    id: 8,
    name: "L-shaped apartments",
    zones: ["residential"],
    width: [20, 28],
    depth: [18, 26],
    build: ({ b, w, d, random: r }) => {
      const h = 3 * intBetween(r, 4, 6);
      const wall = pick(r, FLAT_WALLS);
      b.box(0, 0, d / 2 - 6.5, w - 1, h, 12, wall, FACADES.flat);
      b.box(0, h, d / 2 - 6.5, w - 0.6, 0.5, 12.4, TRIM);
      const backDepth = d - 13;
      b.box(-w / 2 + 5.5, 0, -6, 10, h + 3, backDepth, wall, FACADES.flat);
      b.box(-w / 2 + 5.5, h + 3, -6, 10.4, 0.5, backDepth + 0.4, TRIM);
    },
  },
  {
    id: 9,
    name: "Corner shop",
    zones: ["residential", "commercial"],
    width: [9, 13],
    depth: [9, 12],
    build: ({ b, w, d, random: r }) => {
      const bd = d - 2.4;
      const cz = -1;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 0.6, 4, bd, pick(r, HOUSE_WALLS), FACADES.shop);
      b.box(0, 4, cz, w - 0.4, 0.4, bd + 0.2, TRIM);
      b.box(0, 2.8, front + 0.8, w - 1, 0.12, 1.6, pick(r, AWNINGS));
      b.box(0, 4.4, front - 0.1, w * 0.7, 0.9, 0.2, pick(r, SIGNS));
    },
  },
  {
    id: 10,
    name: "Shops with flats above",
    zones: ["residential", "commercial"],
    width: [14, 20],
    depth: [12, 15],
    build: ({ b, w, d, random: r }) => {
      const upper = 3 * intBetween(r, 2, 4);
      const bd = d - 2;
      const cz = -0.5;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, 4.5, bd, pick(r, MALL_WALLS), FACADES.shop);
      b.box(0, 4.5, cz, w - 1, upper, bd, pick(r, FLAT_WALLS), FACADES.flat);
      b.box(0, 4.4, cz, w - 0.6, 0.3, bd + 0.4, TRIM);
      b.box(0, 4.5 + upper, cz, w - 0.6, 0.5, bd + 0.4, TRIM);
      b.box(0, 3.2, front + 0.5, w - 1.5, 0.12, 1, pick(r, AWNINGS));
    },
  },
  {
    id: 11,
    name: "Office block",
    zones: ["commercial", "industrial"],
    width: [18, 26],
    depth: [16, 22],
    build: ({ b, w, d, random: r }) => {
      const h = 3.6 * intBetween(r, 6, 11);
      b.box(0, 0, 0, w - 0.9, 4, d - 0.9, pick(r, GLASS_TINTS), FACADES.shop);
      b.box(0, 4, 0, w - 1, h - 4, d - 1, pick(r, OFFICE_WALLS), FACADES.office);
      b.box(0, h, 0, w - 0.6, 0.8, d - 0.6, TRIM);
      const units = intBetween(r, 2, 4);
      for (let i = 0; i < units; i += 1) {
        b.box(between(r, -(w - 6) / 2, (w - 6) / 2), h + 0.8, between(r, -(d - 6) / 2, (d - 6) / 2), 2, 1.2, 1.5, STEEL);
      }
    },
  },
  {
    id: 12,
    name: "Glass tower",
    zones: ["commercial"],
    width: [18, 24],
    depth: [18, 24],
    build: ({ b, w, d, random: r }) => {
      const h = 3.6 * intBetween(r, 14, 24);
      b.box(0, 0, 0, w - 0.6, 8, d - 0.6, pick(r, STONES), FACADES.shop);
      b.box(0, 8, -1, w - 5, h, d - 6, pick(r, GLASS_TINTS), FACADES.tower);
      b.box(0, 8 + h, -1, w - 5.4, 1.5, d - 6.4, TRIM);
    },
  },
  {
    id: 13,
    name: "Stepped tower",
    zones: ["commercial"],
    width: [20, 26],
    depth: [20, 26],
    build: ({ b, w, d, random: r }) => {
      const tint = pick(r, GLASS_TINTS);
      const h1 = 3.6 * intBetween(r, 5, 8);
      const h2 = 3.6 * intBetween(r, 6, 10);
      const h3 = 3.6 * intBetween(r, 4, 8);
      b.box(0, 0, 0, w - 1, h1, d - 1, pick(r, OFFICE_WALLS), FACADES.office);
      b.box(0, h1, -0.5, (w - 1) * 0.72, h2, (d - 1) * 0.72, tint, FACADES.tower);
      b.box(0, h1 + h2, -0.8, (w - 1) * 0.45, h3, (d - 1) * 0.45, tint, FACADES.tower);
      b.cylinder(0, h1 + h2 + h3, -0.8, 0.15, 0.1, 8, STEEL, 6);
    },
  },
  {
    id: 14,
    name: "Twin towers",
    zones: ["commercial"],
    width: [26, 34],
    depth: [20, 26],
    build: ({ b, w, d, random: r }) => {
      const tint = pick(r, GLASS_TINTS);
      const tw = ((w - 6) / 2) * 0.9;
      const td = d - 6;
      const h1 = 3.6 * intBetween(r, 16, 24);
      const h2 = 3.6 * intBetween(r, 12, 20);
      b.box(0, 0, 0, w - 0.6, 7.2, d - 0.6, pick(r, STONES), FACADES.shop);
      b.box(-w / 4, 7.2, -0.5, tw, h1, td, tint, FACADES.tower);
      b.box(w / 4, 7.2, -0.5, tw, h2, td, tint, FACADES.tower);
      b.box(-w / 4, 7.2 + h1, -0.5, tw - 0.4, 1.2, td - 0.4, TRIM);
      b.box(w / 4, 7.2 + h2, -0.5, tw - 0.4, 1.2, td - 0.4, TRIM);
      b.box(0, 7.2 + Math.min(h1, h2) * 0.6, -0.5, w / 2 - tw, 3.6, 4, TRIM);
    },
  },
  {
    id: 15,
    name: "Spire tower",
    zones: ["commercial"],
    width: [14, 18],
    depth: [14, 18],
    build: ({ b, w, d, random: r }) => {
      const h = 3.6 * intBetween(r, 18, 28);
      b.box(0, 0, 0, w - 1, 4.5, d - 1, pick(r, STONES), FACADES.shop);
      b.box(0, 4.5, 0, w - 3, h, d - 3, pick(r, GLASS_TINTS), FACADES.tower);
      b.pyramid(0, 4.5 + h, 0, w - 3, d - 3, 5, 0x7f9cb3);
      b.cylinder(0, 9.5 + h, 0, 0.25, 0.05, 10, STEEL, 6);
    },
  },
  {
    id: 16,
    name: "Hotel",
    zones: ["commercial"],
    width: [22, 30],
    depth: [14, 18],
    build: ({ b, w, d, random: r }) => {
      const h = 3.2 * intBetween(r, 9, 14);
      const bd = d - 2.5;
      const cz = -0.75;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, h, bd, pick(r, FLAT_WALLS), FACADES.flat);
      b.box(0, h, cz, w - 0.6, 0.5, bd + 0.4, TRIM);
      b.box(0, 4, front + 0.15, 2.5, h - 4, 0.3, pick(r, AWNINGS));
      b.box(0, 3.5, front + 0.6, 6, 0.25, 1.2, TRIM);
      b.box(0, h + 0.5, front - 0.6, w * 0.5, 2.2, 0.4, pick(r, SIGNS));
    },
  },
  {
    id: 17,
    name: "Shopping mall",
    zones: ["commercial"],
    width: [34, 44],
    depth: [24, 30],
    build: ({ b, w, d, random: r }) => {
      const bd = d - 2;
      const cz = -0.5;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, 4.5, bd, pick(r, STONES), FACADES.shop);
      b.box(0, 4.5, cz, w - 1, 5, bd, pick(r, MALL_WALLS));
      b.box(0, 9.5, cz, w - 0.6, 0.6, bd + 0.4, TRIM);
      b.box(0, 0, front + 0.7, 10, 7, 1.4, pick(r, GLASS_TINTS), FACADES.shop);
      b.box(0, 7.4, front + 0.15, 12, 1.6, 0.3, pick(r, SIGNS));
      for (const x of [-w / 4, 0, w / 4]) b.box(x, 10.1, cz - bd / 4, 3, 1.4, 2.5, STEEL);
    },
  },
  {
    id: 18,
    name: "Bank",
    zones: ["commercial"],
    width: [16, 22],
    depth: [14, 18],
    build: ({ b, w, d, random: r }) => {
      const stone = pick(r, STONES);
      const cz = -1.5;
      const bd = d - 4;
      const front = cz + bd / 2;
      b.box(0, 0, -0.2, w - 1, 0.6, d - 0.6, stone);
      b.box(0, 0.6, cz, w - 2, 7, bd, stone, FACADES.flat);
      b.box(0, 7.6, cz, w - 1.8, 0.5, bd + 0.2, 0xb8ad98);
      b.box(0, 6.8, front + 1.5, w - 3, 0.8, 3, WHITE);
      b.gable(0, 7.6, front + 1.5, w - 3, 3, 2, WHITE, "z");
      for (let i = 0; i < 6; i += 1) {
        b.cylinder(-(w - 5) / 2 + (i * (w - 5)) / 5, 0.6, front + 2.4, 0.35, 0.35, 6.2, WHITE, 8);
      }
      b.box(0, 0.6, front + 0.05, 2, 4, 0.1, DOOR);
    },
  },
  {
    id: 19,
    name: "Petrol station",
    zones: ["commercial", "industrial"],
    width: [22, 28],
    depth: [18, 24],
    build: ({ b, w, d, random: r }) => {
      const brand = pick(r, SIGNS);
      const cz = d / 2 - 7;
      b.box(0, 0, 0, w - 0.4, 0.06, d - 0.4, 0x6d6d6b);
      b.box(0, 4.75, cz, w * 0.6 + 0.2, 0.4, 9.2, brand);
      b.box(0, 4.6, cz, w * 0.6, 0.7, 9, WHITE);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) b.box(sx * w * 0.18, 0, cz + sz * 3, 0.4, 4.6, 0.4, WHITE);
        b.box(sx * w * 0.18, 0, cz, 0.9, 1.6, 0.6, 0xd0d0d0);
      }
      b.box(0, 0, -d / 2 + 4, w * 0.5, 3.6, 6, WHITE, FACADES.shop);
      b.box(0, 3.6, -d / 2 + 4, w * 0.5 + 0.2, 0.5, 6.2, brand);
      b.cylinder(w / 2 - 1.5, 0, d / 2 - 1.5, 0.15, 0.15, 7, STEEL, 6);
      b.box(w / 2 - 1.5, 7, d / 2 - 1.5, 2, 2.4, 0.3, brand);
    },
  },
  {
    id: 20,
    name: "Multi-storey car park",
    zones: ["commercial", "industrial"],
    width: [24, 32],
    depth: [24, 30],
    build: ({ b, w, d, random: r }) => {
      const levels = intBetween(r, 3, 5);
      const iw = w - 1;
      const id = d - 1;
      for (let l = 0; l <= levels; l += 1) {
        const y = l * 3;
        b.box(0, y, 0, iw, 0.4, id, CONCRETE);
        if (l > 0) {
          b.box(0, y + 0.4, id / 2 - 0.1, iw, 1, 0.2, CONCRETE);
          b.box(0, y + 0.4, -id / 2 + 0.1, iw, 1, 0.2, CONCRETE);
          b.box(iw / 2 - 0.1, y + 0.4, 0, 0.2, 1, id - 0.4, CONCRETE);
          b.box(-iw / 2 + 0.1, y + 0.4, 0, 0.2, 1, id - 0.4, CONCRETE);
        }
        if (l < levels) {
          for (const x of [-(w - 3) / 2, 0, (w - 3) / 2]) {
            for (const z of [-(d - 3) / 2, 0, (d - 3) / 2]) b.box(x, y + 0.4, z, 0.5, 2.6, 0.5, CONCRETE);
          }
        }
      }
      b.box(-iw / 2 + 2, 0, -id / 2 + 2, 3.5, levels * 3 + 3, 3.5, TRIM);
      b.box(iw / 2 - 3, 3, id / 2 + 0.1, 2, 2, 0.15, 0x2a6fd6);
    },
  },
  {
    id: 21,
    name: "Warehouse",
    zones: ["industrial"],
    width: [24, 36],
    depth: [20, 30],
    build: ({ b, w, d, random: r }) => {
      b.box(0, 0, 0, w - 1, 8, d - 1, pick(r, INDUSTRIAL_WALLS), FACADES.industrial);
      b.gable(0, 8, 0, w - 0.6, d - 0.6, 2, ROOF_METAL, "x");
      const doors = Math.max(1, Math.floor((w - 4) / 7));
      const spacing = (w - 4) / doors;
      for (let i = 0; i < doors; i += 1) {
        b.box(-(w - 4) / 2 + spacing * (i + 0.5), 0, (d - 1) / 2 + 0.05, 4, 4.5, 0.1, 0x8d949b);
      }
      b.box(0, 5.8, (d - 1) / 2 + 0.06, w * 0.4, 1.2, 0.12, pick(r, SIGNS));
    },
  },
  {
    id: 22,
    name: "Factory with chimneys",
    zones: ["industrial"],
    width: [26, 36],
    depth: [22, 30],
    build: ({ b, w, d, random: r }) => {
      b.box(0, 0, 0, w - 1, 7, d - 1, pick(r, INDUSTRIAL_WALLS), FACADES.industrial);
      const rows = intBetween(r, 3, 5);
      const rowDepth = (d - 1) / rows;
      for (let i = 0; i < rows; i += 1) {
        b.gable(0, 7, -(d - 1) / 2 + rowDepth * (i + 0.5), w - 1, rowDepth, 2.2, ROOF_METAL, "x");
      }
      const chimneys = intBetween(r, 1, 2);
      for (let k = 0; k < chimneys; k += 1) {
        const x = w / 2 - 2.5 - k * 4;
        const z = -d / 2 + 2.5;
        const h = 22 - 4 * k;
        b.cylinder(x, 0, z, 1.1, 0.8, h, BRICK, 10);
        b.cylinder(x, h, z, 0.85, 0.85, 1, RED, 10);
      }
      b.box(-(w - 1) / 4, 0, (d - 1) / 2 + 0.2, 10, 3.6, 0.4, pick(r, OFFICE_WALLS), FACADES.office);
    },
  },
  {
    id: 23,
    name: "Storage tanks",
    zones: ["industrial"],
    width: [22, 30],
    depth: [18, 26],
    build: ({ b, w, d, random: r }) => {
      b.box(0, 0, 0, w - 0.4, 0.1, d - 0.4, 0x777774);
      const n = w < 26 ? 2 : 3;
      const radius = Math.min((w - 2) / (2 * n) - 0.6, (d - 8) / 2, 6);
      for (let i = 0; i < n; i += 1) {
        const x = -(w - 2) / 2 + ((w - 2) / n) * (i + 0.5);
        const h = between(r, 8, 12);
        b.cylinder(x, 0.1, -1, radius, radius, h, 0xd8d8d0, 14);
        b.cylinder(x, 0.1 + h, -1, radius, radius * 0.25, 1.6, 0xd8d8d0, 14);
      }
      b.box(w / 2 - 3.5, 0, d / 2 - 2.5, 6, 3.2, 4, pick(r, HOUSE_WALLS), FACADES.house);
    },
  },
  {
    id: 24,
    name: "Town hall with clock tower",
    zones: ["residential", "commercial"],
    width: [20, 28],
    depth: [16, 22],
    build: ({ b, w, d, random: r }) => {
      const stone = pick(r, STONES);
      const roof = pick(r, ROOFS);
      const bd = d - 2;
      const cz = -0.5;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, 8, bd, stone, FACADES.flat);
      b.gable(0, 8, cz, w - 0.6, bd + 0.4, 3, roof, "x");
      b.box(0, 0, front - 2, 5, 20, 5, stone, FACADES.flat);
      b.box(0, 14.5, front + 0.55, 3, 3, 0.1, WHITE);
      b.box(0, 15.5, front + 0.625, 0.15, 1.3, 0.05, BLACK);
      b.box(0.4, 15.95, front + 0.625, 0.9, 0.15, 0.05, BLACK);
      b.pyramid(0, 20, front - 2, 5.6, 5.6, 4, roof);
    },
  },
  {
    id: 25,
    name: "Hospital",
    zones: ["residential", "commercial"],
    width: [26, 34],
    depth: [18, 24],
    build: ({ b, w, d }) => {
      const bd = d - 3;
      const cz = -1;
      const front = cz + bd / 2;
      b.box(0, 0, cz, w - 1, 15, bd, 0xf2f2ee, FACADES.flat);
      b.box(0, 15, cz, w - 0.6, 0.6, bd + 0.4, TRIM);
      b.cylinder(0, 15.6, cz, 4, 4, 0.15, 0x4a4f55, 16);
      b.box(0, 3.4, front + 1, 8, 0.3, 2, 0x3b7dd8);
      for (const s of [-1, 1]) b.box(s * 3.6, 0, front + 1.8, 0.2, 3.4, 0.2, WHITE);
      b.box(0, 10.5, front + 0.08, 1, 3.2, 0.16, RED);
      b.box(0, 11.6, front + 0.08, 3.2, 1, 0.16, RED);
    },
  },
];

/** The designs that can appear in a district. */
export function designsFor(zone: Zone): readonly BuildingDesign[] {
  return BUILDING_DESIGNS.filter((design) => design.zones.includes(zone));
}
