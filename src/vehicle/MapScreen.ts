import * as THREE from "three";
import { BLOCK, blockCentre, blockOf, LOT_HALF, SIDEWALK, zoneOf } from "../world/CityLayout";
import {
  blockInCity,
  distanceToBorder,
  RING_X,
  RING_Z,
  streetAlongX,
  streetAlongZ,
  WALL_X,
  WALL_Z,
} from "../world/CityLimits";
import type { Zone } from "../world/BuildingDesigns";
import { canDraw } from "./DashTextures";

/**
 * The live map on the dashboard's centre screen: the city blocks around the car, seen from
 * above and turned so the way the car faces is always up, with the police cars and the traffic on
 * it, and the city's border as a red line with nothing but dark beyond it. Drawn on
 * a canvas and redrawn only when a car has moved or turned enough to notice. `MapPainter` does
 * the drawing; the third-person minimap (src/ui/MiniMap.ts) uses it too, with its own frame.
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

/** The police lights on the map swap red and blue this often (ms). */
export const MAP_FLASH_MS = 300;

/** A police car as the maps show it (world metres, physics heading). */
export interface MapPolice {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  /** Out of the chase: a small grey cross, and nothing at all when it is off the map. */
  readonly wrecked: boolean;
  /** It has lost the player: drawn dim amber, without flashing lights. */
  readonly searching: boolean;
}

/** A civilian car as the maps show it: only where it is (world metres). */
export interface MapTraffic {
  readonly x: number;
  readonly z: number;
}

/** The shape of one map picture, in map pixels (canvas pixels / `ratio`). */
export interface MapFrame {
  readonly width: number;
  readonly height: number;
  /** Where the player's car sits. */
  readonly carX: number;
  readonly carY: number;
  /** Map pixels per metre. */
  readonly scale: number;
  /** Size of the police markers and their text; 1 is right for a map seen at its own size. */
  readonly mark: number;
  /** Canvas pixels per map pixel, for sharp drawing on high-DPI screens. */
  readonly ratio: number;
}

/** The dashboard screen. Its picture is seen small, so the police markers are drawn larger. */
export const DASH_FRAME: MapFrame = {
  width: MAP_WIDTH,
  height: MAP_HEIGHT,
  carX: MAP_CAR_X,
  carY: MAP_CAR_Y,
  scale: MAP_SCALE,
  mark: 1.3,
  ratio: 1,
};

/** Half the size of a block's drawn square: the lots plus the sidewalk around them. */
const BLOCK_HALF = LOT_HALF + SIDEWALK;
const BLOCK_REACH = MAP_RANGE + BLOCK_HALF * Math.SQRT2;

const ROAD_COLOUR = "#2b3440";
const OUTSIDE_COLOUR = "#0a0e13";
const BORDER_COLOUR = "#ff3326";
/** Width of the border line, in map pixels. */
const BORDER_WIDTH = 4;
/** Radius of a civilian car's dot, in map pixels at mark 1. */
const TRAFFIC_RADIUS = 1.8;
const TRAFFIC_COLOUR = "#f1ead6";
const ZONE_COLOUR: Record<Zone, string> = {
  residential: "#3f5a3a",
  commercial: "#4a5566",
  industrial: "#5c5246",
};
const SIDEWALK_COLOUR = "#7d8794";
const CENTRE_LINE_COLOUR = "rgba(230, 220, 160, 0.55)";
const CAR_COLOUR = "#4fc3f7";
const POLICE_RED = "#ff3b3b";
const POLICE_BLUE = "#3d7bff";
const SEARCHING_COLOUR = "#e0a030";
const WRECK_COLOUR = "#a4abb3";
const OUTLINE_COLOUR = "#0b1a24";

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
  frame: MapFrame = DASH_FRAME,
): { x: number; y: number } {
  const dx = px - carX;
  const dz = pz - carZ;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  // Along the car's right vector (cos h, sin h) and forward vector (sin h, -cos h).
  const right = dx * cos + dz * sin;
  const forward = dx * sin - dz * cos;
  return { x: frame.carX + right * frame.scale, y: frame.carY - forward * frame.scale };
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

/** True if the police look different from how they were last drawn (same thresholds as the car). */
export function policeChanged(last: readonly MapPolice[], police: readonly MapPolice[]): boolean {
  if (last.length !== police.length) return true;
  return police.some((p, i) => {
    const old = last[i];
    return (
      old === undefined ||
      old.wrecked !== p.wrecked ||
      old.searching !== p.searching ||
      Math.hypot(p.x - old.x, p.z - old.z) > MAP_MIN_MOVE ||
      angleBetween(p.heading, old.heading) > MAP_MIN_TURN
    );
  });
}

/** The traffic close enough to be on the map, copied (the caller may move the same objects later). */
function trafficNear(traffic: readonly MapTraffic[], x: number, z: number, frame: MapFrame): MapTraffic[] {
  const near: MapTraffic[] = [];
  for (const car of traffic) {
    const spot = mapTransform(x, z, 0, car.x, car.z, frame);
    // Within the frame's longest reach from the player's car, whichever way the map is turned.
    const reach = Math.hypot(frame.width, frame.height);
    if (Math.hypot(spot.x - frame.carX, spot.y - frame.carY) < reach) near.push({ x: car.x, z: car.z });
  }
  return near;
}

/** True if the traffic on the map looks different from how it was last drawn. */
function trafficChanged(last: readonly MapTraffic[], traffic: readonly MapTraffic[]): boolean {
  if (last.length !== traffic.length) return true;
  return traffic.some((car, i) => {
    const old = last[i];
    return old === undefined || Math.hypot(car.x - old.x, car.z - old.z) > MAP_MIN_MOVE;
  });
}

/**
 * Where a police car goes on the map: at its own spot when that is inside the frame, otherwise
 * on the frame's edge, on the straight line from the player to it. `angle` is the direction of
 * that line on the screen (0 is up, positive turns right).
 */
export function placeOnMap(
  spot: { readonly x: number; readonly y: number },
  frame: MapFrame,
  inset: number,
): { x: number; y: number; angle: number; onMap: boolean } {
  const dx = spot.x - frame.carX;
  const dy = spot.y - frame.carY;
  // How far along the line the frame's edge is: 1 or more means the spot is inside.
  const toX = dx === 0 ? Infinity : ((dx > 0 ? frame.width - inset : inset) - frame.carX) / dx;
  const toY = dy === 0 ? Infinity : ((dy > 0 ? frame.height - inset : inset) - frame.carY) / dy;
  const t = Math.min(toX, toY);
  const onMap = t >= 1;
  const k = onMap ? 1 : t;
  return { x: frame.carX + dx * k, y: frame.carY + dy * k, angle: Math.atan2(dx, -dy), onMap };
}

const lessMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

/** Which way round the red and blue are at this time. Stays put for people who ask for less motion. */
function flashPhase(now: number): 0 | 1 {
  if (lessMotion?.matches) return 0;
  return Math.floor(now / MAP_FLASH_MS) % 2 === 0 ? 0 : 1;
}

/** A rectangle already taken on the map, which a distance label must not cover. */
interface Taken {
  readonly x: number;
  readonly y: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
}

function overlaps(a: Taken, b: Taken): boolean {
  return Math.abs(a.x - b.x) < a.halfWidth + b.halfWidth && Math.abs(a.y - b.y) < a.halfHeight + b.halfHeight;
}

function clampTo(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Draws the map into a canvas, and remembers what it drew so it can skip needless redraws. */
export class MapPainter {
  private last: MapDrawState | null = null;
  private lastPolice: readonly MapPolice[] = [];
  private lastTraffic: readonly MapTraffic[] = [];
  private lastPhase: 0 | 1 = 0;
  private shown = 0;

  /** `seed` is the city seed, which decides each block's district. */
  constructor(
    private readonly seed: number,
    private frame: MapFrame,
  ) {}

  /** Police cars on the last drawn picture, counting arrows on the edge and wrecks. */
  get policeShown(): number {
    return this.shown;
  }

  /** Use another frame (the canvas changed size) and draw afresh next time. */
  setFrame(frame: MapFrame): void {
    this.frame = frame;
    this.last = null;
  }

  /**
   * Draw the map if enough time has passed and the player, a police car or a civilian car on the
   * map has moved enough (see shouldRedraw), or the police lights have swapped. Returns true if
   * it drew.
   */
  paint(
    ctx: CanvasRenderingContext2D,
    x: number,
    z: number,
    heading: number,
    now: number,
    police: readonly MapPolice[],
    traffic: readonly MapTraffic[] = [],
  ): boolean {
    const last = this.last;
    // Too soon for any redraw: nothing below needs working out.
    if (last !== null && now - last.time < MAP_INTERVAL_MS) return false;
    const near = trafficNear(traffic, x, z, this.frame);
    const phase = police.some((p) => !p.wrecked && !p.searching) ? flashPhase(now) : this.lastPhase;
    if (
      last !== null &&
      !shouldRedraw(last, x, z, heading, now) &&
      phase === this.lastPhase &&
      !policeChanged(this.lastPolice, police) &&
      !trafficChanged(this.lastTraffic, near)
    ) {
      return false;
    }
    this.last = { x, z, heading, time: now };
    // Copied: the caller may move the same objects before the next call.
    this.lastPolice = police.map((p) => ({
      x: p.x,
      z: p.z,
      heading: p.heading,
      wrecked: p.wrecked,
      searching: p.searching,
    }));
    this.lastTraffic = near;
    this.lastPhase = phase;
    this.draw(ctx, x, z, heading, police);
    return true;
  }

  private draw(
    ctx: CanvasRenderingContext2D,
    carX: number,
    carZ: number,
    heading: number,
    police: readonly MapPolice[],
  ): void {
    const f = this.frame;
    ctx.setTransform(f.ratio, 0, 0, f.ratio, 0, 0);
    ctx.fillStyle = OUTSIDE_COLOUR;
    ctx.fillRect(0, 0, f.width, f.height);

    // World layer, turned heading-up: screen = car point + rotation × (world - car) × scale.
    ctx.save();
    ctx.translate(f.carX, f.carY);
    ctx.rotate(-heading);
    ctx.scale(f.scale, f.scale);
    ctx.translate(-carX, -carZ);
    this.drawRoads(ctx, carX, carZ);
    this.drawBlocks(ctx, carX, carZ);
    this.drawCentreLines(ctx, carX, carZ);
    this.drawBorder(ctx, carX, carZ);
    ctx.restore();

    this.drawTraffic(ctx, carX, carZ, heading);
    this.drawNorth(ctx, heading);
    ctx.strokeStyle = "#1d3445";
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, f.width - 3, f.height - 3);
    this.drawPolice(ctx, carX, carZ, heading, police);
  }

  /** The police and, over the ones on the map, the player's arrow. */
  private drawPolice(
    ctx: CanvasRenderingContext2D,
    carX: number,
    carZ: number,
    heading: number,
    police: readonly MapPolice[],
  ): void {
    const f = this.frame;
    const placed = police
      .map((p) => ({
        p,
        metres: Math.hypot(p.x - carX, p.z - carZ),
        at: placeOnMap(mapTransform(carX, carZ, heading, p.x, p.z, f), f, 11 * f.mark),
      }))
      .filter(({ p, at }) => at.onMap || !p.wrecked)
      // Furthest first, so the nearest car is drawn on top.
      .sort((a, b) => b.metres - a.metres);
    this.shown = placed.length;

    const taken: Taken[] = [{ x: f.carX, y: f.carY, halfWidth: 7, halfHeight: 9 }];
    for (const { p, at } of placed) {
      const half = 7 * f.mark;
      taken.push({ x: at.x, y: at.y, halfWidth: half, halfHeight: half });
      if (!at.onMap) continue;
      if (p.wrecked) this.drawWreck(ctx, at.x, at.y);
      else this.drawPoliceCar(ctx, at.x, at.y, p.heading - heading, p.searching);
    }
    this.drawCar(ctx);
    const away = placed.filter(({ at }) => !at.onMap);
    for (const { p, at } of away) this.drawEdgeArrow(ctx, at.x, at.y, at.angle, p.searching);
    // Nearest first. Arrows on top of each other (cars in a line behind the player) share one
    // label: the nearest car's distance and how many there are, such as "280 m ×3".
    const groups: { first: (typeof away)[number]; count: number }[] = [];
    for (const car of away.reverse()) {
      const near = groups.find(({ first }) => Math.hypot(first.at.x - car.at.x, first.at.y - car.at.y) < 14 * f.mark);
      if (near) near.count += 1;
      else groups.push({ first: car, count: 1 });
    }
    for (const { first, count } of groups) {
      const text = `${Math.round(first.metres)} m${count > 1 ? ` ×${count}` : ""}`;
      this.drawDistance(ctx, first.at.x, first.at.y, first.at.angle, text, first.p.searching, taken);
    }
  }

  /** Left and right colours of the police lights, or amber when the car has lost the player. */
  private policeColours(searching: boolean): readonly [string, string] {
    if (searching) return [SEARCHING_COLOUR, SEARCHING_COLOUR];
    return this.lastPhase === 0 ? [POLICE_RED, POLICE_BLUE] : [POLICE_BLUE, POLICE_RED];
  }

  /** A police car on the map: a blunt arrow turned the way it drives, half red and half blue. */
  private drawPoliceCar(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, searching: boolean): void {
    this.drawHalves(ctx, x, y, angle, searching, [[0, -9], [5, -3], [5, 7], [0, 7]]);
  }

  /** On the map's edge: an arrowhead pointing at a police car further away. */
  private drawEdgeArrow(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, searching: boolean): void {
    this.drawHalves(ctx, x, y, angle, searching, [[0, -8], [8, 6], [0, 3]]);
  }

  /**
   * A shape that is the same on both sides, given as its right half (pointing up, from the
   * middle line round to the middle line), with one light colour on each side.
   */
  private drawHalves(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    searching: boolean,
    half: readonly (readonly [number, number])[],
  ): void {
    const [left, right] = this.policeColours(searching);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(this.frame.mark, this.frame.mark);
    if (searching) ctx.globalAlpha = 0.65;
    const trace = (side: number): void => {
      for (const [px, py] of half) ctx.lineTo(px * side, py);
    };
    // White outline round the whole shape, so it stands out on every block colour.
    ctx.beginPath();
    trace(1);
    ctx.closePath();
    trace(-1);
    ctx.closePath();
    ctx.lineJoin = "round";
    ctx.strokeStyle = searching ? OUTLINE_COLOUR : "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    for (const [side, colour] of [
      [-1, left],
      [1, right],
    ] as const) {
      ctx.fillStyle = colour;
      ctx.beginPath();
      trace(side);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  /** A wrecked police car: a small grey cross. */
  private drawWreck(ctx: CanvasRenderingContext2D, x: number, y: number): void {
    const r = 3.5 * this.frame.mark;
    ctx.beginPath();
    ctx.moveTo(x - r, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.moveTo(x + r, y - r);
    ctx.lineTo(x - r, y + r);
    ctx.strokeStyle = OUTLINE_COLOUR;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = WRECK_COLOUR;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  /**
   * The distance beside an edge arrow, on the side towards the player. When cars come from
   * nearly the same way it moves along the edge, then further in, to the first free place.
   */
  private drawDistance(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    text: string,
    searching: boolean,
    taken: Taken[],
  ): void {
    const f = this.frame;
    ctx.font = `bold ${Math.round(11 * f.mark)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const halfWidth = ctx.measureText(text).width / 2 + 3;
    const halfHeight = 6.5 * f.mark;
    const inX = -Math.sin(angle);
    const inY = Math.cos(angle);
    const spotAt = (inward: number, along: number): Taken => {
      const reach = 8 * f.mark + Math.abs(inX) * halfWidth + Math.abs(inY) * halfHeight + inward;
      return {
        x: clampTo(x + inX * reach - inY * along, halfWidth + 3, f.width - halfWidth - 3),
        y: clampTo(y + inY * reach + inX * along, halfHeight + 3, f.height - halfHeight - 3),
        halfWidth,
        halfHeight,
      };
    };
    let spot = spotAt(0, 0);
    search: for (const inward of [0, 14, 28, 42]) {
      for (const along of [0, 14, -14, 28, -28, 42, -42]) {
        const tried = spotAt(inward, along);
        if (taken.some((t) => overlaps(t, tried))) continue;
        spot = tried;
        break search;
      }
    }
    taken.push(spot);
    ctx.fillStyle = "rgba(4, 16, 26, 0.8)";
    ctx.fillRect(spot.x - halfWidth, spot.y - halfHeight, halfWidth * 2, halfHeight * 2);
    ctx.fillStyle = searching ? SEARCHING_COLOUR : "#ffffff";
    ctx.fillText(text, spot.x, spot.y + 0.5);
  }

  /** The tarmac: everything inside the border, near the car. Blocks are drawn over it. */
  private drawRoads(ctx: CanvasRenderingContext2D, carX: number, carZ: number): void {
    const x0 = Math.max(carX - BLOCK_REACH, -WALL_X);
    const x1 = Math.min(carX + BLOCK_REACH, WALL_X);
    const z0 = Math.max(carZ - BLOCK_REACH, -WALL_Z);
    const z1 = Math.min(carZ + BLOCK_REACH, WALL_Z);
    if (x1 <= x0 || z1 <= z0) return;
    ctx.fillStyle = ROAD_COLOUR;
    ctx.fillRect(x0, z0, x1 - x0, z1 - z0);
  }

  /** The border wall, where it is near the car: a strong red line. */
  private drawBorder(ctx: CanvasRenderingContext2D, carX: number, carZ: number): void {
    if (distanceToBorder(carX, carZ) > BLOCK_REACH) return;
    const width = BORDER_WIDTH / this.frame.scale;
    ctx.strokeStyle = BORDER_COLOUR;
    ctx.lineWidth = width;
    ctx.lineJoin = "miter";
    ctx.beginPath();
    // Just outside the wall's face, so the line does not cover the ring road. Sides far away are
    // moved to just off the map, which keeps the numbers small in a very large city.
    const off = width / 2;
    const x0 = Math.max(carX - BLOCK_REACH, -WALL_X - off);
    const x1 = Math.min(carX + BLOCK_REACH, WALL_X + off);
    const z0 = Math.max(carZ - BLOCK_REACH, -WALL_Z - off);
    const z1 = Math.min(carZ + BLOCK_REACH, WALL_Z + off);
    ctx.rect(x0, z0, x1 - x0, z1 - z0);
    ctx.stroke();
  }

  /** The civilian cars: tiny pale dots, only where they are on the map. */
  private drawTraffic(ctx: CanvasRenderingContext2D, carX: number, carZ: number, heading: number): void {
    const f = this.frame;
    const r = TRAFFIC_RADIUS * f.mark;
    ctx.beginPath();
    for (const car of this.lastTraffic) {
      const { x, y } = mapTransform(carX, carZ, heading, car.x, car.z, f);
      if (x < r || y < r || x > f.width - r || y > f.height - r) continue;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.strokeStyle = OUTLINE_COLOUR;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = TRAFFIC_COLOUR;
    ctx.fill();
  }

  /** Every block near the car, as a square coloured by district with a sidewalk edge. */
  private drawBlocks(ctx: CanvasRenderingContext2D, carX: number, carZ: number): void {
    const span = Math.ceil(BLOCK_REACH / BLOCK);
    const here = blockOf(carX, carZ);
    ctx.lineWidth = 2;
    ctx.strokeStyle = SIDEWALK_COLOUR;
    for (let bi = here.bi - span; bi <= here.bi + span; bi += 1) {
      for (let bj = here.bj - span; bj <= here.bj + span; bj += 1) {
        if (!blockInCity(bi, bj)) continue;
        const c = blockCentre(bi, bj);
        if (Math.hypot(c.x - carX, c.z - carZ) > BLOCK_REACH) continue;
        ctx.fillStyle = ZONE_COLOUR[zoneOf(this.seed, bi, bj)];
        ctx.fillRect(c.x - BLOCK_HALF, c.z - BLOCK_HALF, BLOCK_HALF * 2, BLOCK_HALF * 2);
        ctx.strokeRect(c.x - BLOCK_HALF + 1, c.z - BLOCK_HALF + 1, BLOCK_HALF * 2 - 2, BLOCK_HALF * 2 - 2);
      }
    }
  }

  /** Thin dashed lines down the middle of the streets (along Z at x = k × BLOCK, along X at z = (k + ½) × BLOCK), as far as the ring road. */
  private drawCentreLines(ctx: CanvasRenderingContext2D, carX: number, carZ: number): void {
    ctx.strokeStyle = CENTRE_LINE_COLOUR;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    const x0 = Math.max(carX - MAP_RANGE, -RING_X);
    const x1 = Math.min(carX + MAP_RANGE, RING_X);
    const z0 = Math.max(carZ - MAP_RANGE, -RING_Z);
    const z1 = Math.min(carZ + MAP_RANGE, RING_Z);
    for (let k = Math.ceil((carX - MAP_RANGE) / BLOCK); k * BLOCK <= carX + MAP_RANGE; k += 1) {
      if (!streetAlongZ(k)) continue;
      ctx.moveTo(k * BLOCK, z0);
      ctx.lineTo(k * BLOCK, z1);
    }
    for (let k = Math.ceil((carZ - MAP_RANGE) / BLOCK - 0.5); (k + 0.5) * BLOCK <= carZ + MAP_RANGE; k += 1) {
      if (!streetAlongX(k)) continue;
      ctx.moveTo(x0, (k + 0.5) * BLOCK);
      ctx.lineTo(x1, (k + 0.5) * BLOCK);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** The car: an arrow pointing up at its fixed spot on the screen. */
  private drawCar(ctx: CanvasRenderingContext2D): void {
    const x = this.frame.carX;
    const y = this.frame.carY;
    ctx.fillStyle = CAR_COLOUR;
    ctx.strokeStyle = OUTLINE_COLOUR;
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
    ctx.translate(this.frame.width - 18, 18);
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

/** The dashboard's map: a `MapPainter` drawing into the texture on the centre screen. */
export class MapScreen {
  readonly texture: THREE.CanvasTexture | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly painter: MapPainter;

  /** `seed` is the city seed, which decides each block's district. */
  constructor(seed: number) {
    this.painter = new MapPainter(seed, DASH_FRAME);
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
   * Redraw the map for the car at (x, z) facing `heading`, with the police and the traffic on it,
   * if something on it has changed enough (see MapPainter.paint). `now` is in ms. Returns true if
   * it redrew.
   */
  update(
    x: number,
    z: number,
    heading: number,
    now: number,
    police: readonly MapPolice[] = [],
    traffic: readonly MapTraffic[] = [],
  ): boolean {
    if (!this.ctx || !this.texture) return false;
    if (!this.painter.paint(this.ctx, x, z, heading, now, police, traffic)) return false;
    this.texture.needsUpdate = true;
    return true;
  }
}
