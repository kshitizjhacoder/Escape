import * as THREE from "three";
import { GameConfig } from "../core/GameConfig";
import type { Collider } from "../physics/Collision";
import type { Zone } from "./BuildingDesigns";
import {
  BLOCK,
  type BlockPlan,
  blockCentre,
  blockOf,
  CURB_HEIGHT,
  LOT_GROUND,
  LOT_HALF,
  planBlock,
  ROAD_HALF_WIDTH,
  SIDEWALK,
} from "./CityLayout";
import { facadeTexture } from "./FacadeTextures";
import { type Facade, GeometryBuilder, SURFACES, type Surface, type VertexRanges } from "./GeometryBuilder";
import {
  GRASS_TILE,
  type Ground,
  groundAt,
  heightAt,
  isGreen,
  PARK_PATH_HALF,
  VERGE_END,
  VERGE_HEIGHT,
  VERGE_INNER,
  VERGE_OUTER,
} from "./Ground";
import { between, hash3, pick, seededRandom } from "./Random";
import { type FurnitureDesign, LAMPS, plantingFor, type TreeKind, TREES, treeSize } from "./StreetFurniture";

const w = GameConfig.world;

/** Centre-line dash: 3 m painted, 10 m apart. */
export const DASH_LENGTH = 3;
export const DASH_PERIOD = 10;
/** Zebra crossing: stripes 0.5 m wide, 1 m apart, 3 m long, just outside each junction. */
export const ZEBRA_OFFSET = ROAD_HALF_WIDTH + 2;
/** Street trees and lamps along each sidewalk, measured along the side from the block centre. */
export const LAMP_POSITIONS: readonly number[] = [-25, 0, 25];
export const TREE_POSITIONS: readonly number[] = [-37, -12.5, 12.5, 37];

/** Typical collision radius of a street tree's trunk and of a lamp post, in metres. Each design has its own. */
export const TREE_TRUNK_RADIUS = 0.2;
export const LAMP_POST_RADIUS = 0.12;

/** Distance from a block centre to the line of street trees and to the line of lamps. */
const TREE_LINE = LOT_HALF + SIDEWALK / 2;
const LAMP_LINE = LOT_HALF + SIDEWALK - 0.6;

/** The four sidewalks of a block: outward direction, and the turn that points a lamp's arm at the street. */
const SIDEWALK_SIDES = [
  { nx: 1, nz: 0, rotY: Math.PI / 2 },
  { nx: -1, nz: 0, rotY: -Math.PI / 2 },
  { nx: 0, nz: 1, rotY: 0 },
  { nx: 0, nz: -1, rotY: Math.PI },
] as const;

export interface FurnitureSpot {
  readonly kind: "tree" | "lamp";
  readonly x: number;
  readonly z: number;
  readonly rotY: number;
  /** Which sidewalk of the block (0 to 3), or -1 for a tree standing in a park. */
  readonly side: number;
}

/** Every street tree and lamp around the block centred at (cx, cz), in world metres. */
export function streetFurniture(cx: number, cz: number): FurnitureSpot[] {
  const spots: FurnitureSpot[] = [];
  SIDEWALK_SIDES.forEach((side, index) => {
    const at = (line: number, along: number): [number, number] =>
      side.nx !== 0 ? [cx + side.nx * line, cz + along] : [cx + along, cz + side.nz * line];
    for (const along of TREE_POSITIONS) {
      const [x, z] = at(TREE_LINE, along);
      spots.push({ kind: "tree", x, z, rotY: 0, side: index });
    }
    for (const along of LAMP_POSITIONS) {
      const [x, z] = at(LAMP_LINE, along);
      spots.push({ kind: "lamp", x, z, rotY: side.rotY, side: index });
    }
  });
  return spots;
}

/** A street tree or lamp with its design, size and solid radius chosen. */
export interface PlacedFurniture {
  readonly spot: FurnitureSpot;
  readonly design: FurnitureDesign;
  readonly size: number;
  readonly rotY: number;
  /** Solid radius at the base, in metres. */
  readonly radius: number;
  /** Height it stands on: the sidewalk for street trees and lamps, the lawn for park trees. */
  readonly baseY: number;
  /** Height of the ground it lies on once knocked over: the road, or the lawn. */
  readonly fallY: number;
}

/** Park trees: the mix, how many, how far apart, and how far they keep from the paths and the lot edge. */
const PARK_TREES: readonly TreeKind[] = ["oak", "oak", "oak", "birch", "pine", "blossom", "poplar"];
const PARK_TREE_COUNT = 18;
const PARK_TREE_SPACING = 7;
const PARK_TREE_CLEAR = PARK_PATH_HALF + 2.5;
const PARK_TREE_EDGE = LOT_HALF - 3;

/** Trees scattered over a park's four lawns (block-local positions), never on the paths. */
export function parkTreeSpots(seed: number, bi: number, bj: number): { x: number; z: number; kind: TreeKind }[] {
  const random = seededRandom(hash3(seed ^ 0x9a4b, bi, bj));
  const spots: { x: number; z: number; kind: TreeKind }[] = [];
  for (let tries = 0; tries < 200 && spots.length < PARK_TREE_COUNT; tries += 1) {
    const x = (random() < 0.5 ? -1 : 1) * between(random, PARK_TREE_CLEAR, PARK_TREE_EDGE);
    const z = (random() < 0.5 ? -1 : 1) * between(random, PARK_TREE_CLEAR, PARK_TREE_EDGE);
    const kind = pick(random, PARK_TREES);
    if (spots.every((s) => Math.hypot(s.x - x, s.z - z) >= PARK_TREE_SPACING)) spots.push({ x, z, kind });
  }
  return spots;
}

/**
 * The trees and lamps of one block. Each sidewalk has one kind of tree and one kind of lamp
 * (chosen by district), trees vary in size and turn, and the same block always gets the same.
 * A park also gets trees scattered over its lawns (after the street ones).
 */
export function placeFurniture(seed: number, plan: BlockPlan): PlacedFurniture[] {
  const { x, z } = blockCentre(plan.bi, plan.bj);
  const sides = plantingFor(seed, plan.bi, plan.bj, plan.zone);
  const random = seededRandom(hash3(seed ^ 0x7ee5, plan.bi, plan.bj));
  const placed: PlacedFurniture[] = streetFurniture(x, z).map((spot) => {
    const planting = sides[spot.side] as (typeof sides)[number];
    const at = { baseY: CURB_HEIGHT, fallY: 0 };
    if (spot.kind === "tree") {
      const design = TREES[planting.tree];
      const size = treeSize(random, planting.tree);
      return { spot, design, size, rotY: random() * Math.PI * 2, radius: design.radius * size, ...at };
    }
    const design = LAMPS[planting.lamp];
    return { spot, design, size: planting.lampSize, rotY: spot.rotY, radius: design.radius, ...at };
  });
  if (plan.park) {
    for (const tree of parkTreeSpots(seed, plan.bi, plan.bj)) {
      const design = TREES[tree.kind];
      // A little bigger than street trees: they have room to grow.
      const size = treeSize(random, tree.kind) * 1.15;
      placed.push({
        spot: { kind: "tree", x: x + tree.x, z: z + tree.z, rotY: 0, side: -1 },
        design,
        size,
        rotY: random() * Math.PI * 2,
        radius: design.radius * size,
        baseY: LOT_GROUND,
        fallY: LOT_GROUND,
      });
    }
  }
  return placed;
}

/** Grass tint by kind of lawn: park grass is lush, garden lawns a little lighter, verges a little drier. */
export const GRASS_TINT = { park: 0x6a9a48, lawn: 0x7fa257, verge: 0x8aa35e } as const;
/** Gravel colour of park paths. */
const PATH_COLOUR = 0xc9bea3;
const GRASS: Facade = { surface: "grass", cellWidth: GRASS_TILE, floorHeight: GRASS_TILE };

/** Lawn over the whole lot (with crossing gravel paths in a park), and a grass verge along each sidewalk. */
function buildGreen(b: GeometryBuilder, park: boolean): void {
  b.box(0, 0, 0, LOT_HALF * 2, LOT_GROUND, LOT_HALF * 2, park ? GRASS_TINT.park : GRASS_TINT.lawn, GRASS);
  if (park) {
    const pathWidth = PARK_PATH_HALF * 2;
    const half = (LOT_HALF - PARK_PATH_HALF) / 2;
    b.box(0, LOT_GROUND, 0, pathWidth, 0.02, LOT_HALF * 2, PATH_COLOUR);
    // The cross path in two halves, so the two paths never overlap (no depth fighting).
    for (const side of [-1, 1]) {
      b.box(side * (PARK_PATH_HALF + half), LOT_GROUND, 0, half * 2, 0.02, pathWidth, PATH_COLOUR);
    }
  }
  const middle = LOT_HALF + (VERGE_INNER + VERGE_OUTER) / 2;
  const across = VERGE_OUTER - VERGE_INNER;
  for (const side of [-1, 1]) {
    b.box(side * middle, CURB_HEIGHT, 0, across, VERGE_HEIGHT, VERGE_END * 2, GRASS_TINT.verge, GRASS);
    b.box(0, CURB_HEIGHT, side * middle, VERGE_END * 2, VERGE_HEIGHT, across, GRASS_TINT.verge, GRASS);
  }
}

/** Ground colour inside a block, by district. */
const ZONE_GROUND: Record<Zone, number> = {
  residential: 0x6f8a4e,
  commercial: 0xa29d92,
  industrial: 0x85827a,
};

/** Round to the nearest whole block, so the repeating street pattern moves without a visible jump. */
export function snapToBlock(v: number): number {
  return Math.round(v / BLOCK) * BLOCK;
}

/**
 * All geometry of one block (ground, every building, and its street trees and lamps), split
 * by surface. Trees and lamps are not recorded as solid here: their trunk and post outlines
 * come from `placeFurniture`, at their exact sidewalk positions.
 */
export function buildBlockGeometry(plan: BlockPlan, furniture: readonly PlacedFurniture[] = []): GeometryBuilder {
  const b = new GeometryBuilder();
  b.place(0, 0, 0, 0);
  if (isGreen(plan.zone, plan.park)) buildGreen(b, plan.park);
  else b.box(0, 0, 0, LOT_HALF * 2, LOT_GROUND, LOT_HALF * 2, ZONE_GROUND[plan.zone]);
  for (const lot of plan.lots) {
    b.place(lot.x, LOT_GROUND, lot.z, lot.rotY);
    b.shade = lot.shade;
    lot.design.build({ b, w: lot.width, d: lot.depth, random: seededRandom(lot.seed) });
  }
  const { x, z } = blockCentre(plan.bi, plan.bj);
  b.collide = false;
  for (const item of furniture) {
    // A little colour difference between neighbours, so a row of one kind does not look copied.
    b.shade = 0.9 + ((Math.abs(item.spot.x * 7 + item.spot.z * 13) % 10) / 10) * 0.2;
    const start = b.mark();
    item.design.build(b, { x: item.spot.x - x, y: item.baseY, z: item.spot.z - z, rotY: item.rotY, size: item.size });
    b.furnitureRanges.push(b.rangesSince(start));
  }
  b.collide = true;
  b.shade = 1;
  return b;
}

/** Lighting for day and night. */
const DAY = { sky: w.skyColor, sun: 1.0, sky_light: 0.75, glow: 0.15, fogNear: w.fogNear, fogFar: w.fogFar } as const;
const NIGHT = { sky: 0x0c1526, sun: 0.1, sky_light: 0.16, glow: 1.6, fogNear: 40, fogFar: 260 } as const;

/** A street tree or lamp of a built block, as far as knocking it over is concerned. */
interface StandingItem {
  /** Its trunk or post outline, the same object as in the block's colliders. */
  readonly collider: Collider;
  /** Where its vertices lie in each surface mesh of the block. */
  readonly ranges: VertexRanges;
  /** Foot of the trunk or post, block-local. */
  readonly baseX: number;
  readonly baseZ: number;
  /** Trunk or post radius, in metres. */
  readonly radius: number;
  /** Height of its foot, and of the ground it falls onto. */
  readonly baseY: number;
  readonly fallY: number;
  fallen: boolean;
}

interface LoadedBlock {
  readonly bi: number;
  readonly bj: number;
  readonly group: THREE.Group;
  /** Everything solid in the block and on its sidewalks, in world metres. Knocked-over items are removed. */
  readonly colliders: Collider[];
  /** The block's street trees and lamps. */
  readonly items: StandingItem[];
  /** The block's mesh for each surface that has triangles. */
  readonly meshes: Partial<Record<Surface, THREE.Mesh>>;
}

/**
 * The city: an endless street grid with sidewalks, markings, trees and lamps, and blocks of
 * buildings built around the car as it drives.
 *
 * - Streets, sidewalks and markings are the same in every block. They are built
 *   once (about 1 km square) and moved with the car in whole blocks, so they never end.
 * - Buildings, street trees and lamps differ in every block. Blocks within `blockRadius` of the car are built (nearest
 *   first, a few per frame), and blocks that fall behind are removed. A block is the same every
 *   time it is built, because its layout comes from the city seed and its position.
 */
export class CityWorld {
  private readonly ground: THREE.Mesh;
  private readonly streets = new THREE.Group();
  private readonly blockRoot = new THREE.Group();
  private readonly blocks = new Map<string, LoadedBlock>();
  private readonly materials: Record<Surface, THREE.Material>;
  private centre: { bi: number; bj: number } | null = null;
  private pending = 0;
  private nearKey = "";
  private near: Collider[] = [];
  private readonly sun: THREE.DirectionalLight;
  private readonly skyLight: THREE.HemisphereLight;
  private readonly fog: THREE.Fog;
  private readonly sky: THREE.Color;
  private night = false;

  constructor(
    scene: THREE.Scene,
    private readonly seed: number = w.citySeed,
  ) {
    this.sky = new THREE.Color(w.skyColor);
    this.fog = new THREE.Fog(w.skyColor, w.fogNear, w.fogFar);
    scene.background = this.sky;
    scene.fog = this.fog;

    // Asphalt everywhere; blocks and sidewalks sit on top, so the streets are what is left between them.
    this.ground = new THREE.Mesh(
      // Split into 100 m cells: very large triangles lose depth precision on some GPUs.
      new THREE.PlaneGeometry(2400, 2400, 24, 24),
      new THREE.MeshLambertMaterial({ color: 0x3d3e40 }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    scene.add(this.ground);

    this.materials = {
      plain: new THREE.MeshLambertMaterial({ vertexColors: true }),
      punched: new THREE.MeshLambertMaterial({ vertexColors: true, map: facadeTexture("punched") }),
      glass: new THREE.MeshLambertMaterial({ vertexColors: true, map: facadeTexture("glass") }),
      leaf: new THREE.MeshLambertMaterial({ vertexColors: true, map: facadeTexture("leaf") }),
      bark: new THREE.MeshLambertMaterial({ vertexColors: true, map: facadeTexture("bark") }),
      grass: new THREE.MeshLambertMaterial({ vertexColors: true, map: facadeTexture("grass") }),
      // Lamp bulbs: a faint glow by day, bright at night.
      glow: new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0xffe8b0, emissiveIntensity: DAY.glow }),
    };

    this.buildStreets();
    scene.add(this.streets, this.blockRoot);

    this.sun = new THREE.DirectionalLight(0xfff4e0, DAY.sun);
    this.sun.position.set(-30, 50, 20);
    this.skyLight = new THREE.HemisphereLight(0xd6e6f5, 0x56653f, DAY.sky_light);
    scene.add(this.sun, this.skyLight);
  }

  /** True at night. */
  get isNight(): boolean {
    return this.night;
  }

  /** Switch between day and night: darker sky and fog, dim sun, street lamps lit. */
  setNight(night: boolean): void {
    this.night = night;
    const look = night ? NIGHT : DAY;
    this.sky.setHex(look.sky);
    this.fog.color.setHex(look.sky);
    this.fog.near = look.fogNear;
    this.fog.far = look.fogFar;
    this.sun.intensity = look.sun;
    this.skyLight.intensity = look.sky_light;
    (this.materials.glow as THREE.MeshLambertMaterial).emissiveIntensity = look.glow;
  }

  /** What the ground is at (x, z) in this city: asphalt, sidewalk (paving) or grass. Cheap; see `groundAt`. */
  groundAt(x: number, z: number): Ground {
    return groundAt(this.seed, x, z);
  }

  /** Height of the drivable surface at (x, z): road 0, sidewalk CURB_HEIGHT, lawns lower. See `heightAt`. */
  heightAt(x: number, z: number): number {
    return heightAt(this.seed, x, z);
  }

  /** Number of blocks of buildings currently built. */
  get loadedBlocks(): number {
    return this.blocks.size;
  }

  /** Blocks near the car still waiting to be built. */
  get pendingBlocks(): number {
    return this.pending;
  }

  /** The street pattern's position (always whole blocks). Exposed for tests. */
  get streetsOrigin(): { x: number; z: number } {
    return { x: this.streets.position.x, z: this.streets.position.z };
  }

  /** The scene group of a built block, or undefined. Exposed for tests. */
  blockGroup(bi: number, bj: number): THREE.Group | undefined {
    return this.blocks.get(`${bi},${bj}`)?.group;
  }

  /**
   * Everything solid in the 3 × 3 blocks around a point: building walls, pillars, tanks, street
   * trees and lamps. Cached until the point moves into another block, so it is cheap to call
   * every physics step. Blocks not built yet are built on the spot.
   */
  collidersNear(x: number, z: number): readonly Collider[] {
    const { bi, bj } = blockOf(x, z);
    const key = `${bi},${bj}`;
    if (key === this.nearKey) return this.near;
    const near: Collider[] = [];
    for (let di = -1; di <= 1; di += 1) {
      for (let dj = -1; dj <= 1; dj += 1) {
        const block = this.blocks.get(`${bi + di},${bj + dj}`) ?? this.load(bi + di, bj + dj);
        for (const c of block.colliders) near.push(c);
      }
    }
    this.nearKey = key;
    this.near = near;
    return near;
  }

  /** Street trees and lamps lying knocked over in the blocks built now. */
  get fallenCount(): number {
    let count = 0;
    for (const block of this.blocks.values()) {
      for (const item of block.items) if (item.fallen) count += 1;
    }
    return count;
  }

  /**
   * Knock over a street tree or lamp post the car hit hard. `collider` is the one the collision
   * reported; (dirX, dirZ) is the way the car was going, and the tree or post falls that way.
   * Its outline is removed, so the car can drive on over it. Returns false if no standing tree or
   * lamp has that outline. A block that is removed and built again later has it standing again.
   */
  knockDown(collider: Collider, dirX: number, dirZ: number): boolean {
    const found = this.findItem(collider);
    if (!found) return false;
    const { block, item } = found;

    const at = block.colliders.indexOf(item.collider);
    if (at >= 0) block.colliders.splice(at, 1);
    this.nearKey = "";
    item.fallen = true;

    // Fall direction d; if the car was standing still, fall away from the block centre.
    let length = Math.hypot(dirX, dirZ);
    let dx = dirX;
    let dz = dirZ;
    if (!(length > 1e-9)) {
      dx = item.baseX;
      dz = item.baseZ;
      length = Math.hypot(dx, dz) || 1;
    }
    dx /= length;
    dz /= length;
    // Turn 90° about the level axis k = up × d through the foot: straight up becomes d.
    // For a 90° turn, Rodrigues' formula gives v' = k × v + k (k · v).
    const kx = dz;
    const kz = -dx;
    const turn = (v: Float32Array | number[], i: number, ox: number, oy: number, oz: number): [number, number, number] => {
      const x = (v[i] as number) - ox;
      const y = (v[i + 1] as number) - oy;
      const z = (v[i + 2] as number) - oz;
      const dot = kx * x + kz * z;
      // k × v with k = (kx, 0, kz): (0·z − kz·y, kz·x − kx·z, kx·y − 0·x)
      return [-kz * y + kx * dot, kz * x - kx * z, kx * y + kz * dot];
    };
    // Rest the trunk on the asphalt (or the lawn) rather than half sunk in it.
    const lift = Math.max(0, item.radius + 0.02 - (item.baseY - item.fallY));
    const pivotY = item.baseY;

    for (const surface of SURFACES) {
      const [first, end] = item.ranges[surface];
      const mesh = block.meshes[surface];
      if (end <= first || !mesh) continue;
      const geometry = mesh.geometry;
      const position = geometry.getAttribute("position") as THREE.BufferAttribute;
      const normal = geometry.getAttribute("normal") as THREE.BufferAttribute;
      const p = position.array as Float32Array;
      const n = normal.array as Float32Array;
      for (let i = first * 3; i < end * 3; i += 3) {
        const [px, py, pz] = turn(p, i, item.baseX, pivotY, item.baseZ);
        p[i] = px + item.baseX;
        p[i + 1] = py + pivotY + lift;
        p[i + 2] = pz + item.baseZ;
        const [nx, ny, nz] = turn(n, i, 0, 0, 0);
        n[i] = nx;
        n[i + 1] = ny;
        n[i + 2] = nz;
      }
      position.needsUpdate = true;
      normal.needsUpdate = true;
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();
    }
    return true;
  }

  /** The block and standing tree or lamp that own a collider: the same object, else one at the same spot. */
  private findItem(collider: Collider): { block: LoadedBlock; item: StandingItem } | null {
    for (const block of this.blocks.values()) {
      for (const item of block.items) {
        if (!item.fallen && item.collider === collider) return { block, item };
      }
    }
    if (collider.kind !== "circle") return null;
    for (const block of this.blocks.values()) {
      for (const item of block.items) {
        const c = item.collider;
        if (
          !item.fallen &&
          c.kind === "circle" &&
          Math.abs(c.x - collider.x) < 1e-6 &&
          Math.abs(c.z - collider.z) < 1e-6
        ) {
          return { block, item };
        }
      }
    }
    return null;
  }

  /** Keep the city around the car. Call once per frame. */
  update(carX: number, carZ: number): void {
    this.ground.position.set(carX, 0, carZ);
    this.streets.position.set(snapToBlock(carX), 0, snapToBlock(carZ));

    const { bi, bj } = blockOf(carX, carZ);
    const first = this.centre === null;
    const moved = first || this.centre?.bi !== bi || this.centre?.bj !== bj;
    if (!moved && this.pending === 0) return;
    this.centre = { bi, bj };

    const radius = w.blockRadius;
    if (moved) {
      for (const [key, block] of this.blocks) {
        if (Math.abs(block.bi - bi) > radius + 1 || Math.abs(block.bj - bj) > radius + 1) {
          this.unload(key, block);
        }
      }
    }

    const missing: [number, number, number][] = [];
    for (let di = -radius; di <= radius; di += 1) {
      for (let dj = -radius; dj <= radius; dj += 1) {
        if (!this.blocks.has(`${bi + di},${bj + dj}`)) missing.push([bi + di, bj + dj, di * di + dj * dj]);
      }
    }
    missing.sort((a, b) => a[2] - b[2]);
    // Everything is built at once on the first frame; after that a few blocks per frame, nearest
    // first. New blocks appear beyond the fog, so building them over several frames is invisible.
    const budget = first ? missing.length : w.blocksPerFrame;
    const count = Math.min(budget, missing.length);
    for (let i = 0; i < count; i += 1) {
      const [mi, mj] = missing[i] as [number, number, number];
      this.load(mi, mj);
    }
    this.pending = missing.length - count;
  }

  private load(bi: number, bj: number): LoadedBlock {
    const plan = planBlock(this.seed, bi, bj);
    const furniture = placeFurniture(this.seed, plan);
    const builder = buildBlockGeometry(plan, furniture);
    const group = new THREE.Group();
    const { x, z } = blockCentre(bi, bj);
    // Building outlines are block-local; move them to world metres. Add the sidewalk trees and lamps.
    const colliders: Collider[] = builder.colliders.map((c) =>
      c.kind === "box"
        ? { kind: "box", minX: c.minX + x, maxX: c.maxX + x, minZ: c.minZ + z, maxZ: c.maxZ + z }
        : { kind: "circle", x: c.x + x, z: c.z + z, r: c.r },
    );
    const items: StandingItem[] = [];
    furniture.forEach((item, index) => {
      const collider: Collider = {
        kind: "circle",
        x: item.spot.x,
        z: item.spot.z,
        r: item.radius,
        what: item.spot.kind === "tree" ? "tree" : "pole",
      };
      colliders.push(collider);
      const ranges = builder.furnitureRanges[index];
      if (ranges) {
        items.push({
          collider,
          ranges,
          baseX: item.spot.x - x,
          baseZ: item.spot.z - z,
          radius: item.radius,
          baseY: item.baseY,
          fallY: item.fallY,
          fallen: false,
        });
      }
    });
    group.position.set(x, 0, z);
    const meshes: Partial<Record<Surface, THREE.Mesh>> = {};
    for (const surface of SURFACES) {
      const geometry = builder.toGeometry(surface);
      if (geometry) {
        const mesh = new THREE.Mesh(geometry, this.materials[surface]);
        mesh.name = surface;
        meshes[surface] = mesh;
        group.add(mesh);
      }
    }
    group.updateMatrixWorld(true);
    group.matrixAutoUpdate = false;
    for (const child of group.children) child.matrixAutoUpdate = false;
    this.blockRoot.add(group);
    const block: LoadedBlock = { bi, bj, group, colliders, items, meshes };
    this.blocks.set(`${bi},${bj}`, block);
    return block;
  }

  private unload(key: string, block: LoadedBlock): void {
    this.blockRoot.remove(block.group);
    for (const child of block.group.children) {
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    }
    this.blocks.delete(key);
    // Forget the cached nearby list if it used this block.
    this.nearKey = "";
  }

  /** The repeating street pattern: sidewalks, centre dashes and zebra crossings. */
  private buildStreets(): void {
    const n = Math.round(w.streetHalfExtent / BLOCK);
    const blocks: { x: number; z: number }[] = [];
    for (let k = -n; k < n; k += 1) {
      for (let l = -n; l <= n; l += 1) blocks.push(blockCentre(k, l));
    }

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const turn = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const place = (mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, rotY = 0, s = scale): void => {
      turn.setFromAxisAngle(up, rotY);
      mesh.setMatrixAt(i, matrix.compose(position.set(x, y, z), turn, s));
    };

    // Sidewalks: a ring of four raised strips around every block.
    const slab = new THREE.BoxGeometry(1, 1, 1);
    slab.translate(0, 0.5, 0);
    const sidewalks = new THREE.InstancedMesh(
      slab,
      new THREE.MeshLambertMaterial({ color: 0xb6b3ab }),
      blocks.length * 4,
    );
    const outer = LOT_HALF + SIDEWALK;
    const long = new THREE.Vector3(SIDEWALK, CURB_HEIGHT, outer * 2);
    const short = new THREE.Vector3(LOT_HALF * 2, CURB_HEIGHT, SIDEWALK);
    let s = 0;
    for (const c of blocks) {
      for (const side of [-1, 1]) {
        place(sidewalks, s++, c.x + side * (LOT_HALF + SIDEWALK / 2), 0, c.z, 0, long);
        place(sidewalks, s++, c.x, 0, c.z + side * (LOT_HALF + SIDEWALK / 2), 0, short);
      }
    }

    // Road paint sits on the asphalt with a depth offset, so it never flickers.
    const paint = new THREE.MeshBasicMaterial({ color: 0xe6e6dc });
    paint.polygonOffset = true;
    paint.polygonOffsetFactor = -4;
    paint.polygonOffsetUnits = -4;

    // Centre dashes on the street west of each block (along Z) and south of it (along X),
    // stopping before the zebra crossings.
    const dashGeometry = new THREE.PlaneGeometry(0.15, DASH_LENGTH).rotateX(-Math.PI / 2);
    const dashOffsets: number[] = [];
    for (let t = -BLOCK / 2 + DASH_PERIOD; t <= BLOCK / 2 - DASH_PERIOD; t += DASH_PERIOD) {
      if (Math.abs(t) + DASH_LENGTH / 2 < BLOCK / 2 - ZEBRA_OFFSET - 2) dashOffsets.push(t);
    }
    const dashes = new THREE.InstancedMesh(dashGeometry, paint, blocks.length * dashOffsets.length * 2);
    let d = 0;
    for (const c of blocks) {
      const streetX = c.x - BLOCK / 2;
      const streetZ = c.z - BLOCK / 2;
      for (const t of dashOffsets) {
        place(dashes, d++, streetX, 0.02, c.z + t);
        place(dashes, d++, c.x + t, 0.02, streetZ, Math.PI / 2);
      }
    }

    // Zebra crossings on all four arms of the junction at each block's south-west corner.
    const stripeGeometry = new THREE.PlaneGeometry(0.5, 3).rotateX(-Math.PI / 2);
    const stripeOffsets: number[] = [];
    for (let t = -ROAD_HALF_WIDTH + 1; t <= ROAD_HALF_WIDTH - 1 + 1e-9; t += 1) stripeOffsets.push(t);
    const zebras = new THREE.InstancedMesh(stripeGeometry, paint, blocks.length * 4 * stripeOffsets.length);
    let z = 0;
    for (const c of blocks) {
      const jx = c.x - BLOCK / 2;
      const jz = c.z - BLOCK / 2;
      for (const arm of [-1, 1]) {
        for (const t of stripeOffsets) {
          place(zebras, z++, jx + t, 0.02, jz + arm * ZEBRA_OFFSET);
          place(zebras, z++, jx + arm * ZEBRA_OFFSET, 0.02, jz + t, Math.PI / 2);
        }
      }
    }

    for (const mesh of [sidewalks, dashes, zebras]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    this.streets.add(sidewalks, dashes, zebras);
  }
}
