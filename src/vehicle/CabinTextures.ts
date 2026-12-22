import * as THREE from "three";

/**
 * Small repeating textures for the cabin trim, made from data (no canvas, no image files), so
 * they also exist in unit tests. All but the glass sheen are grey and are tinted by the
 * material colour: leather on the dashboard top and the wheel, a fine stipple on the moulded
 * plastic, cloth on the headliner and pillars, and brushed metal on the trim strips.
 */

/** Size of one texture tile in pixels. */
export const CABIN_TILE = 64;

/** How many metres one tile covers on the cabin parts (see `boxUV` in Cockpit). */
export const CABIN_TILE_METRES = 0.12;

type RGBA = readonly [number, number, number, number];

/** Whole-number hash of a pixel position, from 0 to 1. */
function noise(x: number, y: number, salt: number): number {
  let h = Math.imul(x ^ 0x2c1b3c6d, 0x297a2d39) ^ Math.imul(y + salt * 7919, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Smooth noise that repeats every tile, from lattice points `cell` pixels apart. */
function tiledNoise(x: number, y: number, cell: number, salt: number): number {
  const n = CABIN_TILE / cell;
  const gx = x / cell;
  const gy = y / cell;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const at = (i: number, j: number): number => noise(((i % n) + n) % n, ((j % n) + n) % n, salt);
  const top = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
  const bottom = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
  return top * (1 - sy) + bottom * sy;
}

/**
 * Distance to the nearest of a few random points per cell (cellular noise), tiled: small
 * values at the middle of a pebble, larger towards the creases between pebbles.
 */
function cells(x: number, y: number, cell: number, salt: number): number {
  const n = CABIN_TILE / cell;
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  let best = 9;
  for (let j = -1; j <= 1; j += 1) {
    for (let i = -1; i <= 1; i += 1) {
      const ix = cx + i;
      const iy = cy + j;
      const wx = ((ix % n) + n) % n;
      const wy = ((iy % n) + n) % n;
      const px = (ix + 0.15 + noise(wx, wy, salt) * 0.7) * cell;
      const py = (iy + 0.15 + noise(wx, wy, salt + 1) * 0.7) * cell;
      best = Math.min(best, Math.hypot(px - x, py - y) / cell);
    }
  }
  return best;
}

const grey = (v: number): RGBA => {
  const g = Math.max(0, Math.min(255, Math.round(v)));
  return [g, g, g, 255];
};

/** Pebbled leather: soft pebbles with darker creases and a slow, blotchy tone. */
export function leatherPixel(x: number, y: number): RGBA {
  const pebble = cells(x, y, 5, 3);
  const crease = pebble > 0.55 ? (pebble - 0.55) * 70 : 0;
  const tone = tiledNoise(x, y, 16, 9) * 14;
  return grey(232 + tone - crease - noise(x, y, 4) * 8);
}

/** Moulded plastic: a fine, low-contrast stipple. */
export function grainPixel(x: number, y: number): RGBA {
  return grey(236 + tiledNoise(x, y, 4, 17) * 12 + noise(x, y, 21) * 7);
}

/** Woven cloth for the headliner, pillars and visors: a fine cross-hatch. */
export function clothPixel(x: number, y: number): RGBA {
  const weave = (x + y) % 4 < 2 ? 4 : -2;
  const cross = (x - y + 64) % 4 < 2 ? 2 : -1;
  return grey(230 + weave + cross + tiledNoise(x, y, 8, 31) * 10 + noise(x, y, 33) * 4);
}

/** Brushed metal: fine horizontal streaks. */
export function brushedPixel(x: number, y: number): RGBA {
  const streak = tiledNoise(x, y, 1, 41) * 0.2 + tiledNoise(x * 8, y, 64, 43) * 0.5 + noise(0, y, 47) * 0.3;
  return grey(200 + streak * 55);
}

/**
 * Steering-wheel leather for a torus: u runs round the rim, v round the tube. Pebbled
 * leather with two rows of stitches along the inside of the rim (v = 0.5, facing the hub).
 */
export function rimPixel(x: number, y: number): RGBA {
  const base = leatherPixel(x, y)[0];
  const seam = Math.abs(y - 32);
  if (seam < 1) return grey(base * 0.45); // the seam itself
  // Stitch rows on each side of the seam: short, light, slanted dashes.
  if (seam >= 3 && seam < 5) {
    const along = (x + (y > 32 ? 1 : 0)) % 6;
    if (along < 3) return grey(255);
  }
  return grey(base);
}

/** Glass cover over the gauges: clear, with a faint sheen sweeping across the upper left. */
export function sheenPixel(x: number, y: number): RGBA {
  // y = 0 is the bottom of the glass.
  const d = (x + (CABIN_TILE - y) * 1.6) / (CABIN_TILE * 2.6);
  const band = Math.exp(-(((d - 0.32) / 0.08) ** 2)) * 0.22 + Math.exp(-(((d - 0.47) / 0.03) ** 2)) * 0.12;
  const top = (y / CABIN_TILE) ** 3 * 0.08;
  const alpha = Math.min(1, 0.03 + band + top);
  return [255, 255, 255, Math.round(alpha * 255)];
}

export type CabinKind = "leather" | "grain" | "cloth" | "brushed" | "rim" | "sheen";

const PIXELS: Record<CabinKind, (x: number, y: number) => RGBA> = {
  leather: leatherPixel,
  grain: grainPixel,
  cloth: clothPixel,
  brushed: brushedPixel,
  rim: rimPixel,
  sheen: sheenPixel,
};

const cache = new Map<CabinKind, THREE.DataTexture>();

/** A repeating cabin texture. Shared by every cockpit, as the pictures never change. */
export function cabinTexture(kind: CabinKind): THREE.DataTexture {
  const cached = cache.get(kind);
  if (cached) return cached;
  const size = CABIN_TILE;
  const data = new Uint8Array(size * size * 4);
  const pixel = PIXELS[kind];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const i = (y * size + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = kind === "sheen" ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  if (kind === "sheen") texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  cache.set(kind, texture);
  return texture;
}
