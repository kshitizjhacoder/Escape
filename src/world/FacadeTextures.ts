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

/** Build a repeating facade texture. Works without a browser (no canvas), so tests can build the city. */
export function facadeTexture(kind: "punched" | "glass"): THREE.DataTexture {
  const size = FACADE_TILE;
  const data = new Uint8Array(size * size * 4);
  const pixel = kind === "punched" ? punchedPixel : glassPixel;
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
