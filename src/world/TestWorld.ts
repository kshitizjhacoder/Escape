import * as THREE from "three";
import { GameConfig } from "../core/GameConfig";

/** Centre-line dash: 3 m painted, 7 m gap. */
export const DASH_LENGTH = 3;
export const DASH_PERIOD = 10;
/** Marker posts on both road edges, this far apart. */
export const POST_SPACING = 30;

const w = GameConfig.world;
/** Half the paved width: two lanes plus a shoulder on each side. */
export const ROAD_HALF_WIDTH = w.laneWidth + w.shoulderWidth;
/** White edge lines sit just outside the lanes. */
export const EDGE_LINE_X = w.laneWidth + 0.1;
/** Nothing tall is placed closer to the road centre than this. */
export const SCENERY_CLEARANCE = ROAD_HALF_WIDTH + 2.5;

/**
 * Round `z` to the nearest whole multiple of `period`. The scenery moves in these steps,
 * so a pattern that repeats every `period` metres never visibly jumps.
 */
export function snapToPeriod(z: number, period: number): number {
  return Math.round(z / period) * period;
}

/** Small seeded random generator, so the roadside looks the same on every load. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** A tree or bush placement, in scenery-local metres. */
export interface Placement {
  readonly x: number;
  readonly z: number;
  readonly size: number;
  readonly turn: number;
}

/**
 * Trees for one repeat of the scenery pattern (z from -period/2 to +period/2).
 * Every tree stands clear of the road and its shoulders.
 */
export function treePlacements(count: number, seed: number): Placement[] {
  const random = seededRandom(seed);
  const period = w.sceneryPeriod;
  const result: Placement[] = [];
  for (let i = 0; i < count; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    // Most trees near the road, a few further out, so the roadside feels like a tree line.
    const distance = SCENERY_CLEARANCE + 1 + random() ** 1.6 * 45;
    result.push({
      x: side * distance,
      z: -period / 2 + random() * period,
      size: 0.75 + random() * 0.7,
      turn: random() * Math.PI * 2,
    });
  }
  return result;
}

/**
 * Flat test world: grass, an endless two-lane road along Z (traffic keeps left), roadside
 * trees, bushes and marker posts, sky, fog and light. No collisions yet.
 *
 * The road and scenery are built once, about 1.2 km long, from a pattern that repeats every
 * `sceneryPeriod` metres. `update` moves them with the car in whole periods, so the road
 * never ends and nothing visibly jumps. The fog hides the far end.
 */
export class TestWorld {
  private readonly scenery = new THREE.Group();
  private readonly ground: THREE.Mesh;

  constructor(scene: THREE.Scene) {
    scene.background = new THREE.Color(w.skyColor);
    scene.fog = new THREE.Fog(w.skyColor, w.fogNear, w.fogFar);

    // Grass: one large plane that follows the car. It is a flat colour, so moving it is invisible.
    this.ground = new THREE.Mesh(
      // Split into 100 m cells: very large triangles lose depth precision and let the
      // grass show through the road on some GPUs.
      new THREE.PlaneGeometry(2400, 2400, 24, 24),
      new THREE.MeshLambertMaterial({ color: 0x5b8a3c }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    scene.add(this.ground);

    this.buildRoad();
    this.buildRoadside();
    scene.add(this.scenery);

    // Sun plus sky light. The sky light lifts the shaded cockpit faces.
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.0);
    sun.position.set(-30, 50, 20);
    scene.add(sun);
    scene.add(new THREE.HemisphereLight(0xd6e6f5, 0x56653f, 0.75));
  }

  /** The scenery group's position along Z. Exposed for tests. */
  get sceneryZ(): number {
    return this.scenery.position.z;
  }

  /** How far the road reaches, in world Z, as [nearest-to-minus, nearest-to-plus]. */
  get roadExtent(): readonly [number, number] {
    return [this.scenery.position.z - w.sceneryHalfLength, this.scenery.position.z + w.sceneryHalfLength];
  }

  /** Keep the road and scenery around the car. Call once per frame. */
  update(carX: number, carZ: number): void {
    this.ground.position.set(carX, 0, carZ);
    this.scenery.position.z = snapToPeriod(carZ, w.sceneryPeriod);
  }

  private buildRoad(): void {
    const length = w.sceneryHalfLength * 2;
    // Road layers sit just above the grass. They are split into 10 m pieces and drawn with a
    // depth offset, so the grass can never show through them (z-fighting).
    const segments = length / 10;
    const layer = (material: THREE.Material, level: number): THREE.Material => {
      material.polygonOffset = true;
      material.polygonOffsetFactor = -level;
      material.polygonOffsetUnits = -level;
      return material;
    };

    const asphalt = new THREE.Mesh(
      new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2, length, 1, segments),
      layer(new THREE.MeshLambertMaterial({ color: 0x3a3b3d }), 2),
    );
    asphalt.rotation.x = -Math.PI / 2;
    asphalt.position.y = 0.03;
    this.scenery.add(asphalt);

    // Gravel verge beyond the asphalt.
    const verge = layer(new THREE.MeshLambertMaterial({ color: 0x7a6f58 }), 1);
    for (const side of [-1, 1]) {
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(1.2, length, 1, segments), verge);
      strip.rotation.x = -Math.PI / 2;
      strip.position.set(side * (ROAD_HALF_WIDTH + 0.6), 0.02, 0);
      this.scenery.add(strip);
    }

    const paint = layer(new THREE.MeshBasicMaterial({ color: 0xe6e6dc }), 4);
    for (const side of [-1, 1]) {
      const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.15, length, 1, segments), paint);
      edge.rotation.x = -Math.PI / 2;
      edge.position.set(side * EDGE_LINE_X, 0.04, 0);
      this.scenery.add(edge);
    }

    const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    const one = new THREE.Vector3(1, 1, 1);
    const matrix = new THREE.Matrix4();
    const dashCount = length / DASH_PERIOD;
    const dashes = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.15, DASH_LENGTH), paint, dashCount);
    for (let i = 0; i < dashCount; i += 1) {
      const z = -w.sceneryHalfLength + DASH_PERIOD / 2 + i * DASH_PERIOD;
      dashes.setMatrixAt(i, matrix.compose(new THREE.Vector3(0, 0.04, z), flat, one));
    }
    this.scenery.add(dashes);

    // Red-and-white marker posts just outside the verge.
    const postsPerSide = length / POST_SPACING;
    const posts = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.12, 1.0, 0.12),
      new THREE.MeshLambertMaterial({ color: 0xeeeeee }),
      postsPerSide * 2,
    );
    const caps = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.13, 0.15, 0.13),
      new THREE.MeshLambertMaterial({ color: 0xc0392b }),
      postsPerSide * 2,
    );
    const still = new THREE.Quaternion();
    let index = 0;
    for (const side of [-1, 1]) {
      for (let i = 0; i < postsPerSide; i += 1) {
        const x = side * (ROAD_HALF_WIDTH + 1.5);
        const z = -w.sceneryHalfLength + POST_SPACING / 2 + i * POST_SPACING;
        posts.setMatrixAt(index, matrix.compose(new THREE.Vector3(x, 0.5, z), still, one));
        caps.setMatrixAt(index, matrix.compose(new THREE.Vector3(x, 0.93, z), still, one));
        index += 1;
      }
    }
    this.scenery.add(posts, caps);
  }

  private buildRoadside(): void {
    const period = w.sceneryPeriod;
    const repeats = (w.sceneryHalfLength * 2) / period;
    const trees = treePlacements(70, 7);
    const bushes = treePlacements(90, 21).map((p) => ({ ...p, size: p.size * 0.6 }));

    const count = trees.length * repeats;
    const trunks = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.15, 0.22, 1.6, 6),
      new THREE.MeshLambertMaterial({ color: 0x5a3f2a }),
      count,
    );
    const crowns = new THREE.InstancedMesh(
      new THREE.ConeGeometry(1.5, 3.8, 7),
      new THREE.MeshLambertMaterial({ color: 0x2f5d2a }),
      count,
    );
    const shrubs = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(0.9, 0),
      new THREE.MeshLambertMaterial({ color: 0x3f6e2e, flatShading: true }),
      bushes.length * repeats,
    );

    const matrix = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const scale = new THREE.Vector3();
    let t = 0;
    let b = 0;
    for (let r = 0; r < repeats; r += 1) {
      const offset = -w.sceneryHalfLength + period / 2 + r * period;
      for (const p of trees) {
        turn.setFromAxisAngle(up, p.turn);
        scale.setScalar(p.size);
        trunks.setMatrixAt(t, matrix.compose(new THREE.Vector3(p.x, 0.8 * p.size, p.z + offset), turn, scale));
        crowns.setMatrixAt(t, matrix.compose(new THREE.Vector3(p.x, 3.3 * p.size, p.z + offset), turn, scale));
        t += 1;
      }
      for (const p of bushes) {
        turn.setFromAxisAngle(up, p.turn);
        scale.set(p.size * 1.3, p.size, p.size * 1.1);
        shrubs.setMatrixAt(b, matrix.compose(new THREE.Vector3(p.x, 0.35 * p.size, p.z + offset), turn, scale));
        b += 1;
      }
    }
    this.scenery.add(trunks, crowns, shrubs);
  }
}
