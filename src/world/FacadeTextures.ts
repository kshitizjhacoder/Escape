import * as THREE from "three";

/** Size of one facade tile in pixels. One tile is one window bay of one floor. */
export const FACADE_TILE = 64;

type RGB = readonly [number, number, number];

/**
 * Punched window: light wall (tinted by the building colour) around a dark window with a
 * lighter reflection in its upper half and a sill below. Row 0 is the bottom of the tile.
 */
export function punchedPixel(x: number, y: number): RGB {
  const inWindow = x >= 18 && x < 46 && y >= 18 && y < 50;
  if (inWindow) {
    if (x === 18 || x === 45 || y === 49 || x === 31 || x === 32) return [205, 205, 200]; // frame and mullion
    return y >= 36 ? [104, 122, 140] : [62, 74, 90];
  }
  if (y >= 14 && y < 18 && x >= 15 && x < 49) return [214, 214, 210]; // sill
  return [246, 246, 244];
}

/**
 * Curtain wall: mostly glass with a thin mullion at the tile's left edge and a floor band at
 * its bottom. Glass gets lighter towards the top of each floor, like a sky reflection.
 */
export function glassPixel(x: number, y: number): RGB {
  if (x < 3) return [228, 230, 232];
  if (y < 9) return [196, 198, 200];
  const lift = Math.round(((y - 9) / (FACADE_TILE - 9)) * 46);
  return [70 + lift, 96 + lift, 122 + lift];
}

/** Whole-number hash of a pixel position, from 0 to 1. */
function noise(x: number, y: number, salt: number): number {
  let h = Math.imul(x ^ 0x27d4eb2d, 0x9e3779b1) ^ Math.imul(y + salt, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Smooth noise that repeats every FACADE_TILE pixels, from lattice points `cell` pixels apart. */
function tiledNoise(x: number, y: number, cell: number, salt: number): number {
  const n = FACADE_TILE / cell;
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
 * Foliage: clumps of leaves with dark gaps between them and a few bright leaf tips.
 * Grey, so the tree's vertex colour gives it its green, red or pink.
 */
export function leafPixel(x: number, y: number): RGB {
  const clumps = tiledNoise(x, y, 16, 11) * 0.6 + tiledNoise(x, y, 8, 23) * 0.3 + noise(x, y, 5) * 0.1;
  const v = clumps < 0.36 ? 110 + clumps * 120 : 170 + (clumps - 0.36) * 135;
  const tip = noise(x, y, 77) > 0.97 ? 30 : 0;
  const g = Math.min(255, Math.round(v + tip));
  return [g, g, g];
}

/**
 * Bark and painted metal: vertical grain with fine cracks. Grey, tinted by the vertex colour
 * (brown for trunks, white for birch, dark green or grey for lamp posts).
 */
export function barkPixel(x: number, y: number): RGB {
  const grain = tiledNoise(x, y, 4, 31) * 0.25 + tiledNoise(x * 4, y, 16, 41) * 0.5 + noise(x, y, 3) * 0.25;
  const crack = tiledNoise(x, y, 8, 53) < 0.18 ? -60 : 0;
  const g = Math.max(0, Math.min(255, Math.round(150 + grain * 100 + crack)));
  return [g, g, g];
}

/**
 * Lawn seen from above: soft patches of lighter and darker grass, fine blade speckle, a few
 * dark gaps and bright blade tips, and faint dry (warmer) patches. Near-grey, so the vertex
 * colour gives each district its green; the slight warmth survives the tint as hue variation.
 */
export function grassPixel(x: number, y: number): RGB {
  const patches = tiledNoise(x, y, 32, 61) * 0.45 + tiledNoise(x, y, 8, 67) * 0.3;
  const blades = noise(x, y, 71) * 0.25;
  let v = 120 + (patches + blades) * 120;
  const speck = noise(x, y, 83);
  if (speck > 0.94) v -= 45; // shadow between blades
  else if (speck < 0.04) v += 35; // a sunlit tip
  const dry = Math.max(0, tiledNoise(x, y, 16, 89) - 0.62) * 2.6; // 0 to about 1 in a few patches
  const g = Math.max(0, Math.min(255, Math.round(v)));
  const r = Math.max(0, Math.min(255, Math.round(v * (0.94 + dry * 0.25))));
  const b = Math.max(0, Math.min(255, Math.round(v * (0.9 - dry * 0.15))));
  return [r, g, b];
}

export type DetailKind = "punched" | "glass" | "leaf" | "bark" | "grass";

const PIXELS: Record<DetailKind, (x: number, y: number) => RGB> = {
  punched: punchedPixel,
  glass: glassPixel,
  leaf: leafPixel,
  bark: barkPixel,
  grass: grassPixel,
};

/** Build a repeating facade texture. Works without a browser (no canvas), so tests can build the city. */
export function facadeTexture(kind: DetailKind): THREE.DataTexture {
  const size = FACADE_TILE;
  const data = new Uint8Array(size * size * 4);
  const pixel = PIXELS[kind];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b] = pixel(x, y);
      const i = (y * size + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  // Mipmaps and anisotropic filtering keep facades clean when seen along a street at a low angle.
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
