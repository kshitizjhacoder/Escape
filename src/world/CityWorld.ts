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
import { GeometryBuilder, SURFACES, type Surface } from "./GeometryBuilder";
import { seededRandom } from "./Random";

const w = GameConfig.world;

/** Centre-line dash: 3 m painted, 10 m apart. */
export const DASH_LENGTH = 3;
export const DASH_PERIOD = 10;
/** Zebra crossing: stripes 0.5 m wide, 1 m apart, 3 m long, just outside each junction. */
export const ZEBRA_OFFSET = ROAD_HALF_WIDTH + 2;
/** Street trees and lamps along each sidewalk, measured along the side from the block centre. */
export const LAMP_POSITIONS: readonly number[] = [-25, 0, 25];
export const TREE_POSITIONS: readonly number[] = [-37, -12.5, 12.5, 37];

/** Collision radius of a street tree's trunk and of a lamp post, in metres. */
export const TREE_TRUNK_RADIUS = 0.25;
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
}

/** Every street tree and lamp around the block centred at (cx, cz), in world metres. */
export function streetFurniture(cx: number, cz: number): FurnitureSpot[] {
  const spots: FurnitureSpot[] = [];
  for (const side of SIDEWALK_SIDES) {
    const at = (line: number, along: number): [number, number] =>
      side.nx !== 0 ? [cx + side.nx * line, cz + along] : [cx + along, cz + side.nz * line];
    for (const along of TREE_POSITIONS) {
      const [x, z] = at(TREE_LINE, along);
      spots.push({ kind: "tree", x, z, rotY: 0 });
    }
    for (const along of LAMP_POSITIONS) {
      const [x, z] = at(LAMP_LINE, along);
      spots.push({ kind: "lamp", x, z, rotY: side.rotY });
    }
  }
  return spots;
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

/** All geometry of one block (ground plus every building), split by surface. */
export function buildBlockGeometry(plan: BlockPlan): GeometryBuilder {
  const b = new GeometryBuilder();
  b.place(0, 0, 0, 0);
  b.box(0, 0, 0, LOT_HALF * 2, LOT_GROUND, LOT_HALF * 2, ZONE_GROUND[plan.zone]);
  for (const lot of plan.lots) {
    b.place(lot.x, LOT_GROUND, lot.z, lot.rotY);
    b.shade = lot.shade;
    lot.design.build({ b, w: lot.width, d: lot.depth, random: seededRandom(lot.seed) });
  }
  return b;
}

interface LoadedBlock {
  readonly bi: number;
  readonly bj: number;
  readonly group: THREE.Group;
  /** Everything solid in the block and on its sidewalks, in world metres. */
  readonly colliders: readonly Collider[];
}

/**
 * The city: an endless street grid with sidewalks, markings, trees and lamps, and blocks of
 * buildings built around the car as it drives. No collisions yet.
 *
 * - Streets, sidewalks, markings, trees and lamps are the same in every block. They are built
 *   once (about 1 km square) and moved with the car in whole blocks, so they never end.
 * - Buildings differ in every block. Blocks within `blockRadius` of the car are built (nearest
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

  constructor(
    scene: THREE.Scene,
    private readonly seed: number = w.citySeed,
  ) {
    scene.background = new THREE.Color(w.skyColor);
    scene.fog = new THREE.Fog(w.skyColor, w.fogNear, w.fogFar);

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
    };

    this.buildStreets();
    scene.add(this.streets, this.blockRoot);

    const sun = new THREE.DirectionalLight(0xfff4e0, 1.0);
    sun.position.set(-30, 50, 20);
    scene.add(sun);
    scene.add(new THREE.HemisphereLight(0xd6e6f5, 0x56653f, 0.75));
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
    const builder = buildBlockGeometry(planBlock(this.seed, bi, bj));
    const group = new THREE.Group();
    const { x, z } = blockCentre(bi, bj);
    // Building outlines are block-local; move them to world metres. Add the sidewalk trees and lamps.
    const colliders: Collider[] = builder.colliders.map((c) =>
      c.kind === "box"
        ? { kind: "box", minX: c.minX + x, maxX: c.maxX + x, minZ: c.minZ + z, maxZ: c.maxZ + z }
        : { kind: "circle", x: c.x + x, z: c.z + z, r: c.r },
    );
    for (const spot of streetFurniture(x, z)) {
      colliders.push({ kind: "circle", x: spot.x, z: spot.z, r: spot.kind === "tree" ? TREE_TRUNK_RADIUS : LAMP_POST_RADIUS });
    }
    group.position.set(x, 0, z);
    for (const surface of SURFACES) {
      const geometry = builder.toGeometry(surface);
      if (geometry) group.add(new THREE.Mesh(geometry, this.materials[surface]));
    }
    group.updateMatrixWorld(true);
    group.matrixAutoUpdate = false;
    for (const child of group.children) child.matrixAutoUpdate = false;
    this.blockRoot.add(group);
    const block: LoadedBlock = { bi, bj, group, colliders };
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

  /** The repeating street pattern: sidewalks, centre dashes, zebra crossings, trees and lamps. */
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

    // Street trees and lamps along every sidewalk. Lamps lean their arm out over the street.
    const treeBuilder = new GeometryBuilder();
    treeBuilder.cylinder(0, 0, 0, 0.14, 0.18, 2.2, 0x5a3f2a, 6);
    treeBuilder.cylinder(0, 2.0, 0, 1.2, 1.55, 1.3, 0x3d6b30, 7);
    treeBuilder.cylinder(0, 3.3, 0, 1.55, 0, 1.8, 0x467a36, 7);
    const lampBuilder = new GeometryBuilder();
    lampBuilder.cylinder(0, 0, 0, 0.09, 0.07, 6.5, 0x4a4f55, 6);
    lampBuilder.box(0, 6.3, 0.8, 0.12, 0.12, 1.6, 0x4a4f55);
    lampBuilder.box(0, 6.15, 1.5, 0.35, 0.15, 0.6, 0xfff1c0);
    const furniture = new THREE.MeshLambertMaterial({ vertexColors: true });
    const sidesPerBlock = 4;
    const trees = new THREE.InstancedMesh(
      treeBuilder.toGeometry("plain") as THREE.BufferGeometry,
      furniture,
      blocks.length * sidesPerBlock * TREE_POSITIONS.length,
    );
    const lamps = new THREE.InstancedMesh(
      lampBuilder.toGeometry("plain") as THREE.BufferGeometry,
      furniture,
      blocks.length * sidesPerBlock * LAMP_POSITIONS.length,
    );
    const random = seededRandom(this.seed ^ 0x2545f491);
    const treeScale = new THREE.Vector3();
    let t = 0;
    let l = 0;
    for (const c of blocks) {
      for (const spot of streetFurniture(c.x, c.z)) {
        if (spot.kind === "tree") {
          treeScale.setScalar(0.85 + random() * 0.35);
          place(trees, t++, spot.x, CURB_HEIGHT, spot.z, random() * Math.PI * 2, treeScale);
        } else {
          place(lamps, l++, spot.x, CURB_HEIGHT, spot.z, spot.rotY);
        }
      }
    }

    for (const mesh of [sidewalks, dashes, zebras, trees, lamps]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    this.streets.add(sidewalks, dashes, zebras, trees, lamps);
  }
}
