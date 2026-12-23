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
import { borderColliders, CityBorder } from "./CityBorder";
import { blockInCity, streetAlongX, streetAlongZ } from "./CityLimits";
import { facadeTexture } from "./FacadeTextures";
import { type Facade, GeometryBuilder, SURFACES, type Surface, type VertexRanges } from "./GeometryBuilder";
import {
  GRASS_TILE,
  cityGroundAt,
  cityHeightAt,
  type Ground,
  isGreen,
  PARK_PATH_HALF,
  VERGE_END,
  VERGE_HEIGHT,
  VERGE_INNER,
  VERGE_OUTER,
} from "./Ground";
import { between, hash3, pick, seededRandom } from "./Random";
import { Sky, sunDirection } from "./Sky";
import { type FurnitureDesign, LAMPS, plantingFor, type TreeKind, TREES, treeSize } from "./StreetFurniture";

const w = GameConfig.world;
const look = GameConfig.scene;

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
export const GRASS_TINT = { park: 0x58b836, lawn: 0x6cc443, verge: 0x7cc84c } as const;
/** Gravel colour of park paths. */
const PATH_COLOUR = 0xe6d3a8;
/** Flower colours for park beds and verges: red, yellow, pink, violet, orange, white. */
const FLOWERS = [0xe8303a, 0xffd23f, 0xff6fae, 0x9b5de5, 0xff8c2a, 0xfaf6ee] as const;
/** Flowers use the foliage surface (speckled petals), so the drawn ground stays lawn or paving. */
const PETALS: Facade = { surface: "leaf", cellWidth: 0.5, floorHeight: 0.5 };

/**
 * A flower bed: a strip `long` × `wide` metres centred at (cx, cz) on ground at y0, planted
 * with low clumps of mixed colours. Visual only: too low to be solid, and not recorded.
 */
function flowerBed(b: GeometryBuilder, random: () => number, cx: number, y0: number, cz: number, long: number, wide: number, alongX: boolean): void {
  const count = Math.max(3, Math.round(long * 1.6));
  for (let i = 0; i < count; i += 1) {
    const t = ((i + 0.5) / count - 0.5) * (long - 0.4);
    const o = between(random, -0.3, 0.3) * (wide - 0.3);
    const x = cx + (alongX ? t : o);
    const z = cz + (alongX ? o : t);
    const r = between(random, 0.2, 0.32);
    b.cylinder(x, y0, z, r, r * 0.7, between(random, 0.15, 0.26), pick(random, FLOWERS), 5, PETALS);
  }
}
const GRASS: Facade = { surface: "grass", cellWidth: GRASS_TILE, floorHeight: GRASS_TILE };

/** Lawn over the whole lot (with crossing gravel paths in a park), and a grass verge along each sidewalk. */
function buildGreen(b: GeometryBuilder, park: boolean, random: () => number): void {
  b.box(0, 0, 0, LOT_HALF * 2, LOT_GROUND, LOT_HALF * 2, park ? GRASS_TINT.park : GRASS_TINT.lawn, GRASS);
  const collide = b.collide;
  b.collide = false;
  if (park) {
    const pathWidth = PARK_PATH_HALF * 2;
    const half = (LOT_HALF - PARK_PATH_HALF) / 2;
    b.box(0, LOT_GROUND, 0, pathWidth, 0.02, LOT_HALF * 2, PATH_COLOUR);
    // The cross path in two halves, so the two paths never overlap (no depth fighting).
    for (const side of [-1, 1]) {
      b.box(side * (PARK_PATH_HALF + half), LOT_GROUND, 0, half * 2, 0.02, pathWidth, PATH_COLOUR);
    }
    // Flower beds along both sides of each path arm, between the path and the park trees.
    const off = PARK_PATH_HALF + 1.1;
    for (const arm of [-1, 1]) {
      for (const side of [-1, 1]) {
        for (const at of [10, 27]) {
          flowerBed(b, random, side * off, LOT_GROUND, arm * at, 9, 1.2, false);
          flowerBed(b, random, arm * at, LOT_GROUND, side * off, 9, 1.2, true);
        }
      }
    }
  }
  const middle = LOT_HALF + (VERGE_INNER + VERGE_OUTER) / 2;
  const across = VERGE_OUTER - VERGE_INNER;
  for (const side of [-1, 1]) {
    b.box(side * middle, CURB_HEIGHT, 0, across, VERGE_HEIGHT, VERGE_END * 2, GRASS_TINT.verge, GRASS);
    b.box(0, CURB_HEIGHT, side * middle, VERGE_END * 2, VERGE_HEIGHT, across, GRASS_TINT.verge, GRASS);
    // Small flower patches on the verges, between the street trees and the lamps.
    const vergeY = CURB_HEIGHT + VERGE_HEIGHT;
    for (const along of [-31, -6, 6, 31]) {
      flowerBed(b, random, side * middle, vergeY, along, 2.4, 0.9, false);
      flowerBed(b, random, along, vergeY, side * middle, 2.4, 0.9, true);
    }
  }
  b.collide = collide;
}

/** Ground colour inside a block, by district. */
const ZONE_GROUND: Record<Zone, number> = {
  residential: 0x6cb848,
  commercial: 0xe2cfae,
  industrial: 0xbcae94,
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
  if (isGreen(plan.zone, plan.park)) buildGreen(b, plan.park, seededRandom(hash3(0xf10e5, plan.bi, plan.bj)));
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
const DAY = {
  sky: w.skyColor,
  sun: look.sunIntensity,
  sunColor: look.sunColor,
  sky_light: look.skyLightIntensity,
  glow: 0.15,
  fogNear: w.fogNear,
  fogFar: w.fogFar,
} as const;
const NIGHT = {
  sky: look.nightHorizon,
  sun: look.moonIntensity,
  sunColor: look.moonColor,
  sky_light: look.nightSkyLightIntensity,
  glow: 1.6,
  fogNear: 40,
  fogFar: 260,
} as const;

/** Surfaces whose meshes cast sun shadows (lawns and lamp bulbs only receive them). */
const SHADOW_CASTERS: ReadonlySet<Surface> = new Set<Surface>(["plain", "punched", "glass", "leaf", "bark"]);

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
 * The city: a street grid with sidewalks, markings, trees and lamps, and blocks of
 * buildings built around the car as it drives.
 *
 * - Streets, sidewalks and markings are the same in every block. They are built
 *   once (about 1 km square) and moved with the car in whole blocks. Near the edge of the city
 *   (see CityLimits) the parts that would lie outside it are left out.
 * - Buildings, street trees and lamps differ in every block. Blocks within `blockRadius` of the car are built (nearest
 *   first, a few per frame), and blocks that fall behind are removed. A block is the same every
 *   time it is built, because its layout comes from the city seed and its position.
 * - Around it all runs the ring road, and outside that the border (see CityBorder).
 */
/** One kind of repeated street part, with every place it has in the full pattern. */
interface StreetPart {
  readonly mesh: THREE.InstancedMesh;
  /** The full pattern's matrices, 16 numbers for each place. */
  readonly all: Float32Array;
  /** Which street or block of the pattern each place belongs to. */
  readonly owners: readonly StreetOwner[];
}

/** A block, or the stretch of street along Z or X beside a block, as offsets from the pattern's middle. */
interface StreetOwner {
  readonly kind: "block" | "alongZ" | "alongX";
  /** The block, or for a street: the street's number and the block beside it. */
  readonly bi: number;
  readonly bj: number;
}

/** True if this part of the pattern is in the city when the pattern's middle is at block (oi, oj). */
function ownerInCity(owner: StreetOwner, oi: number, oj: number): boolean {
  const bi = owner.bi + oi;
  const bj = owner.bj + oj;
  if (owner.kind === "block") return blockInCity(bi, bj);
  // A stretch of street exists if its line does and it lies between the ring road's two sides.
  return owner.kind === "alongZ" ? streetAlongZ(bi) && blockInCity(0, bj) : streetAlongX(bj) && blockInCity(bi, 0);
}

/** How many blocks' surroundings `collidersNear` remembers. */
const NEAR_CACHE_SIZE = 8;

export class CityWorld {
  private readonly ground: THREE.Mesh;
  private readonly streets = new THREE.Group();
  private readonly streetParts: StreetPart[] = [];
  /** The block the street pattern stands at, and whether any of it is left out there. */
  private streetsAt: { oi: number; oj: number } = { oi: 0, oj: 0 };
  private streetsCut = false;
  private readonly border: CityBorder;
  private readonly blockRoot = new THREE.Group();
  private readonly blocks = new Map<string, LoadedBlock>();
  private readonly materials: Record<Surface, THREE.Material>;
  private centre: { bi: number; bj: number } | null = null;
  private pending = 0;
  /** Solid things around recently asked blocks (the player and the police ask from different ones). */
  private readonly nearCache = new Map<string, readonly Collider[]>();
  private readonly sun: THREE.DirectionalLight;
  private readonly sunDir = sunDirection();
  private readonly skyLight: THREE.HemisphereLight;
  private readonly skyDome = new Sky();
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
      new THREE.MeshLambertMaterial({ color: 0x2a2c30 }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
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
    this.border = new CityBorder(this.materials);
    scene.add(this.streets, this.blockRoot, this.border.group);

    // Warm sun from the sun's place in the sky, with a shadow camera that follows the car (`update`).
    this.sun = new THREE.DirectionalLight(DAY.sunColor, DAY.sun);
    this.sun.castShadow = look.shadows;
    const shadow = this.sun.shadow;
    const e = look.shadowHalfExtent;
    shadow.mapSize.set(look.shadowMapSize, look.shadowMapSize);
    shadow.camera.left = -e;
    shadow.camera.right = e;
    shadow.camera.top = e;
    shadow.camera.bottom = -e;
    shadow.camera.near = 1;
    shadow.camera.far = 400;
    shadow.bias = -0.0004;
    shadow.normalBias = 0.04;
    shadow.camera.updateProjectionMatrix();
    this.placeSun(0, 0);
    // Blue sky light from above, warm bounce from the sunlit ground below.
    this.skyLight = new THREE.HemisphereLight(look.skyLightColor, look.groundBounceColor, DAY.sky_light);
    scene.add(this.sun, this.sun.target, this.skyLight, this.skyDome.group);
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
    this.sun.color.setHex(look.sunColor);
    this.skyLight.intensity = look.sky_light;
    (this.materials.glow as THREE.MeshLambertMaterial).emissiveIntensity = look.glow;
    this.skyDome.setNight(night);
    this.border.setNight(night);
  }

  /**
   * Put the sun's shadow camera over (x, z): a square `shadowHalfExtent` metres around it,
   * moved in whole shadow-map pixels so the shadow edges do not crawl as the car drives.
   */
  private placeSun(x: number, z: number): void {
    const d = this.sunDir;
    // Level direction towards the sun (h) and the level axis across it (u). A shadow-map pixel is
    // `step` metres along u, and step / sin(elevation) metres along h on the ground.
    const hl = Math.hypot(d.x, d.z) || 1;
    const hx = d.x / hl;
    const hz = d.z / hl;
    const step = (2 * look.shadowHalfExtent) / look.shadowMapSize;
    const slant = step / Math.max(0.2, d.y);
    const a = Math.round((x * hz - z * hx) / step) * step;
    const b = Math.round((x * hx + z * hz) / slant) * slant;
    const cx = hz * a + hx * b;
    const cz = -hx * a + hz * b;
    this.sun.target.position.set(cx, 0, cz);
    this.sun.position.set(cx + d.x * 200, d.y * 200, cz + d.z * 200);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
  }

  /** What the ground is at (x, z) in this city: asphalt, sidewalk (paving) or grass. Cheap; see `cityGroundAt`. */
  groundAt(x: number, z: number): Ground {
    return cityGroundAt(this.seed, x, z);
  }

  /** Height of the drivable surface at (x, z): road 0, sidewalk CURB_HEIGHT, lawns lower. See `cityHeightAt`. */
  heightAt(x: number, z: number): number {
    return cityHeightAt(this.seed, x, z);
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
   * trees and lamps, and the border wall at the edge of the city. Cached until the point moves into another block, so it is cheap to call
   * every physics step. Blocks not built yet are built on the spot.
   */
  collidersNear(x: number, z: number): readonly Collider[] {
    const { bi, bj } = blockOf(x, z);
    const key = `${bi},${bj}`;
    const cached = this.nearCache.get(key);
    if (cached) return cached;
    const near: Collider[] = borderColliders(bi, bj);
    for (let di = -1; di <= 1; di += 1) {
      for (let dj = -1; dj <= 1; dj += 1) {
        if (!blockInCity(bi + di, bj + dj)) continue;
        const block = this.blocks.get(`${bi + di},${bj + dj}`) ?? this.load(bi + di, bj + dj);
        for (const c of block.colliders) near.push(c);
      }
    }
    // Building a block above clears the cache, so this is stored last.
    if (this.nearCache.size >= NEAR_CACHE_SIZE) this.nearCache.clear();
    this.nearCache.set(key, near);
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
    this.nearCache.clear();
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
    this.placeSun(carX, carZ);
    this.placeStreets(snapToBlock(carX), snapToBlock(carZ));
    this.border.update(carX, carZ);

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
        if (!blockInCity(bi + di, bj + dj)) continue;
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
        mesh.castShadow = SHADOW_CASTERS.has(surface);
        mesh.receiveShadow = true;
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
    this.nearCache.clear();
  }

  /**
   * Put the street pattern's middle at (x, z), whole blocks, and leave out everything in it that
   * would lie outside the city. Inside the city the whole pattern is used and only moves.
   */
  private placeStreets(x: number, z: number): void {
    this.streets.position.set(x, 0, z);
    const oi = Math.round(x / BLOCK);
    const oj = Math.round(z / BLOCK);
    if (oi === this.streetsAt.oi && oj === this.streetsAt.oj) return;
    this.streetsAt = { oi, oj };
    this.cutStreets();
  }

  private cutStreets(): void {
    const { oi, oj } = this.streetsAt;
    const n = Math.round(w.streetHalfExtent / BLOCK);
    const cut = !blockInCity(oi - n - 1, oj - n - 1) || !blockInCity(oi + n + 1, oj + n + 1);
    // Whole before and whole now: nothing to change.
    if (!cut && !this.streetsCut) return;
    this.streetsCut = cut;
    for (const { mesh, all, owners } of this.streetParts) {
      const shown = mesh.instanceMatrix.array as Float32Array;
      let count = 0;
      owners.forEach((owner, i) => {
        if (!ownerInCity(owner, oi, oj)) return;
        shown.set(all.subarray(i * 16, i * 16 + 16), count * 16);
        count += 1;
      });
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** The repeating street pattern: sidewalks, centre dashes and zebra crossings. */
  private buildStreets(): void {
    const n = Math.round(w.streetHalfExtent / BLOCK);
    const blocks: { x: number; z: number; bi: number; bj: number }[] = [];
    for (let k = -n; k < n; k += 1) {
      for (let l = -n; l <= n; l += 1) blocks.push({ ...blockCentre(k, l), bi: k, bj: l });
    }
    const owners: Record<"sidewalks" | "dashes" | "zebras", StreetOwner[]> = { sidewalks: [], dashes: [], zebras: [] };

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
      new THREE.MeshLambertMaterial({ color: 0xdccbb0 }),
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
        const owner = { kind: "block", bi: c.bi, bj: c.bj } as const;
        owners.sidewalks.push(owner, owner);
      }
    }

    // Road paint sits on the asphalt with a depth offset, so it never flickers. Lit, so shadows
    // fall across it: crisp white zebras and a yellow centre line.
    const paint = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x303030 });
    const yellow = new THREE.MeshLambertMaterial({ color: 0xffc928, emissive: 0x2a2000 });
    for (const m of [paint, yellow]) {
      m.polygonOffset = true;
      m.polygonOffsetFactor = -4;
      m.polygonOffsetUnits = -4;
    }

    // Centre dashes on the street west of each block (along Z) and south of it (along X),
    // stopping before the zebra crossings.
    const dashGeometry = new THREE.PlaneGeometry(0.15, DASH_LENGTH).rotateX(-Math.PI / 2);
    const dashOffsets: number[] = [];
    for (let t = -BLOCK / 2 + DASH_PERIOD; t <= BLOCK / 2 - DASH_PERIOD; t += DASH_PERIOD) {
      if (Math.abs(t) + DASH_LENGTH / 2 < BLOCK / 2 - ZEBRA_OFFSET - 2) dashOffsets.push(t);
    }
    const dashes = new THREE.InstancedMesh(dashGeometry, yellow, blocks.length * dashOffsets.length * 2);
    let d = 0;
    for (const c of blocks) {
      const streetX = c.x - BLOCK / 2;
      const streetZ = c.z - BLOCK / 2;
      // The street west of block (bi, bj) is number bi along Z; the one on its -Z side is number bj - 1 along X.
      const alongZ = { kind: "alongZ", bi: c.bi, bj: c.bj } as const;
      const alongX = { kind: "alongX", bi: c.bi, bj: c.bj - 1 } as const;
      for (const t of dashOffsets) {
        place(dashes, d++, streetX, 0.02, c.z + t);
        place(dashes, d++, c.x + t, 0.02, streetZ, Math.PI / 2);
        owners.dashes.push(alongZ, alongX);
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
        // Each arm belongs to the stretch of street it crosses, so a junction at the edge has no arm into nothing.
        const alongZ = { kind: "alongZ", bi: c.bi, bj: c.bj - (arm < 0 ? 1 : 0) } as const;
        const alongX = { kind: "alongX", bi: c.bi - (arm < 0 ? 1 : 0), bj: c.bj - 1 } as const;
        for (const t of stripeOffsets) {
          place(zebras, z++, jx + t, 0.02, jz + arm * ZEBRA_OFFSET);
          place(zebras, z++, jx + arm * ZEBRA_OFFSET, 0.02, jz + t, Math.PI / 2);
          owners.zebras.push(alongZ, alongX);
        }
      }
    }

    for (const mesh of [sidewalks, dashes, zebras]) {
      mesh.receiveShadow = true;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    this.streets.add(sidewalks, dashes, zebras);
    for (const [mesh, list] of [
      [sidewalks, owners.sidewalks],
      [dashes, owners.dashes],
      [zebras, owners.zebras],
    ] as const) {
      this.streetParts.push({ mesh, all: Float32Array.from(mesh.instanceMatrix.array), owners: list });
    }
    this.cutStreets();
  }
}
