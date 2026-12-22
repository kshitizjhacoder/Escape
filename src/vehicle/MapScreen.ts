import * as THREE from "three";
import { BLOCK, blockCentre, blockOf, LOT_HALF, SIDEWALK, zoneOf } from "../world/CityLayout";
import type { Zone } from "../world/BuildingDesigns";
import { canDraw } from "./DashTextures";

/**
 * The live map on the dashboard's centre screen: the city blocks around the car, seen from
 * above and turned so the way the car faces is always up. Drawn on a canvas and redrawn only
 * when the car has moved or turned enough to notice.
 * Unit tests run without a browser; there the texture is null and nothing is drawn.
 */

/** Canvas size in pixels. The screen it goes on should have the same 256 : 144 shape. */
export const MAP_WIDTH = 256;
export const MAP_HEIGHT = 144;
/** Where the car sits on the screen: a bit below the middle, so more of the road ahead shows. */
export const MAP_CAR_X = 128;
export const MAP_CAR_Y = 100;
/** Pixels per metre. */
export const MAP_SCALE = 0.9;
/** Blocks whose centre is further than this (plus half a block's diagonal) are not drawn. */
export const MAP_RANGE = 220;
/** Redraw at most this often (ms), and only after moving or turning more than these. */
export const MAP_INTERVAL_MS = 100;
export const MAP_MIN_MOVE = 0.5;
export const MAP_MIN_TURN = 0.02;

/** Half the size of a block's drawn square: the lots plus the sidewalk around them. */
const BLOCK_HALF = LOT_HALF + SIDEWALK;
const BLOCK_REACH = MAP_RANGE + BLOCK_HALF * Math.SQRT2;

const ROAD_COLOUR = "#2b3440";
const ZONE_COLOUR: Record<Zone, string> = {
  residential: "#3f5a3a",
  commercial: "#4a5566",
  industrial: "#5c5246",
};
const SIDEWALK_COLOUR = "#7d8794";
const CENTRE_LINE_COLOUR = "rgba(230, 220, 160, 0.55)";
const CAR_COLOUR = "#4fc3f7";

/**
 * Where a world point appears on the map, in canvas pixels, for a car at (carX, carZ) facing
 * `heading` (0 faces -Z, positive turns right towards +X). A point straight ahead appears
 * straight above the car; a point to the car's right appears to its right.
 */
export function mapTransform(
  carX: number,
  carZ: number,
  heading: number,
  px: number,
  pz: number,
): { x: number; y: number } {
  const dx = px - carX;
  const dz = pz - carZ;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  // Along the car's right vector (cos h, sin h) and forward vector (sin h, -cos h).
  const right = dx * cos + dz * sin;
  const forward = dx * sin - dz * cos;
  return { x: MAP_CAR_X + right * MAP_SCALE, y: MAP_CAR_Y - forward * MAP_SCALE };
}

/** Where and when the map was last drawn. */
export interface MapDrawState {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  /** Time of the draw, in ms. */
  readonly time: number;
}

/** Smallest difference between two angles, in radians (0 to π). */
function angleBetween(a: number, b: number): number {
  const d = Math.abs(a - b) % (Math.PI * 2);
  return d > Math.PI ? Math.PI * 2 - d : d;
}

/**
 * True if the map should be redrawn: never drawn yet, or at least MAP_INTERVAL_MS since the last
 * draw and the car has since moved more than MAP_MIN_MOVE or turned more than MAP_MIN_TURN.
 */
export function shouldRedraw(last: MapDrawState | null, x: number, z: number, heading: number, now: number): boolean {
  if (last === null) return true;
  if (now - last.time < MAP_INTERVAL_MS) return false;
  const moved = Math.hypot(x - last.x, z - last.z) > MAP_MIN_MOVE;
  return moved || angleBetween(heading, last.heading) > MAP_MIN_TURN;
}

export class MapScreen {
  readonly texture: THREE.CanvasTexture | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private last: MapDrawState | null = null;

  /** `seed` is the city seed, which decides each block's district. */
  constructor(private readonly seed: number) {
    let ctx: CanvasRenderingContext2D | null = null;
    let texture: THREE.CanvasTexture | null = null;
    if (canDraw()) {
      const canvas = document.createElement("canvas");
      canvas.width = MAP_WIDTH;
      canvas.height = MAP_HEIGHT;
      ctx = canvas.getContext("2d");
      if (ctx) {
        texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 8;
        ctx.fillStyle = ROAD_COLOUR;
        ctx.fillRect(0, 0, MAP_WIDTH, MAP_HEIGHT);
      }
    }
    this.ctx = ctx;
    this.texture = texture;
  }

  /**
   * Redraw the map for the car at (x, z) facing `heading`, if enough time has passed and the car
   * has moved or turned enough (see shouldRedraw). `now` is in ms. Returns true if it redrew.
   */
  update(x: number, z: number, heading: number, now: number): boolean {
    const ctx = this.ctx;
    if (!ctx || !this.texture) return false;
    if (!shouldRedraw(this.last, x, z, heading, now)) return false;
    this.last = { x, z, heading, time: now };
    this.draw(ctx, x, z, heading);
    this.texture.needsUpdate = true;
    return true;
  }

  private draw(ctx: CanvasRenderingContext2D, carX: number, carZ: number, heading: number): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = ROAD_COLOUR;
    ctx.fillRect(0, 0, MAP_WIDTH, MAP_HEIGHT);

    // World layer, turned heading-up: screen = car point + rotation × (world - car) × scale.
    ctx.save();
    ctx.translate(MAP_CAR_X, MAP_CAR_Y);
    ctx.rotate(-heading);
    ctx.scale(MAP_SCALE, MAP_SCALE);
    ctx.translate(-carX, -carZ);
    this.drawBlocks(ctx, carX, carZ);
    this.drawCentreLines(ctx, carX, carZ);
    ctx.restore();

    this.drawCar(ctx);
    this.drawNorth(ctx, heading);
    ctx.strokeStyle = "#1d3445";
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, MAP_WIDTH - 3, MAP_HEIGHT - 3);
  }

  /** Every block near the car, as a square coloured by district with a sidewalk edge. */
  private drawBlocks(ctx: CanvasRenderingContext2D, carX: number, carZ: number): void {
    const span = Math.ceil(BLOCK_REACH / BLOCK);
    const here = blockOf(carX, carZ);
    ctx.lineWidth = 2;
    ctx.strokeStyle = SIDEWALK_COLOUR;
    for (let bi = here.bi - span; bi <= here.bi + span; bi += 1) {
      for (let bj = here.bj - span; bj <= here.bj + span; bj += 1) {
        const c = blockCentre(bi, bj);
        if (Math.hypot(c.x - carX, c.z - carZ) > BLOCK_REACH) continue;
        ctx.fillStyle = ZONE_COLOUR[zoneOf(this.seed, bi, bj)];
        ctx.fillRect(c.x - BLOCK_HALF, c.z - BLOCK_HALF, BLOCK_HALF * 2, BLOCK_HALF * 2);
        ctx.strokeRect(c.x - BLOCK_HALF + 1, c.z - BLOCK_HALF + 1, BLOCK_HALF * 2 - 2, BLOCK_HALF * 2 - 2);
      }
    }
  }

  /** Thin dashed lines down the middle of the streets (along Z at x = k × BLOCK, along X at z = (k + ½) × BLOCK). */
  private drawCentreLines(ctx: CanvasRenderingContext2D, carX: number, carZ: number): void {
    ctx.strokeStyle = CENTRE_LINE_COLOUR;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    for (let k = Math.ceil((carX - MAP_RANGE) / BLOCK); k * BLOCK <= carX + MAP_RANGE; k += 1) {
      ctx.moveTo(k * BLOCK, carZ - MAP_RANGE);
      ctx.lineTo(k * BLOCK, carZ + MAP_RANGE);
    }
    for (let k = Math.ceil((carZ - MAP_RANGE) / BLOCK - 0.5); (k + 0.5) * BLOCK <= carZ + MAP_RANGE; k += 1) {
      ctx.moveTo(carX - MAP_RANGE, (k + 0.5) * BLOCK);
      ctx.lineTo(carX + MAP_RANGE, (k + 0.5) * BLOCK);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** The car: an arrow pointing up at its fixed spot on the screen. */
  private drawCar(ctx: CanvasRenderingContext2D): void {
    const x = MAP_CAR_X;
    const y = MAP_CAR_Y;
    ctx.fillStyle = CAR_COLOUR;
    ctx.strokeStyle = "#0b1a24";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y - 9);
    ctx.lineTo(x + 6, y + 6);
    ctx.lineTo(x, y + 3);
    ctx.lineTo(x - 6, y + 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  /** A small "N" with a pointer near the top-right corner, turned to point at world north (-Z). */
  private drawNorth(ctx: CanvasRenderingContext2D, heading: number): void {
    ctx.save();
    ctx.translate(MAP_WIDTH - 18, 18);
    ctx.fillStyle = "rgba(4, 16, 26, 0.75)";
    ctx.beginPath();
    ctx.arc(0, 0, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(-heading);
    ctx.fillStyle = "#ff5a3c";
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(4, -5);
    ctx.lineTo(-4, -5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#f4f7fa";
    ctx.font = "bold 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", 0, 2);
    ctx.restore();
  }
}
