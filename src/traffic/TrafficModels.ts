import * as THREE from "three";
import { TRAFFIC_DESIGNS, type TrafficCarView } from "./TrafficDesigns";
import { buildShapes, Kind, wheelGeometry, type LampSpot, type TrafficShape } from "./TrafficShapes";

/**
 * Draws all civilian cars. The shapes are in TrafficShapes.ts; here every design is one
 * InstancedMesh, so the whole crowd costs a handful of draw calls: one per design in use, one for
 * all wheels, one for the shadows and headlight pools on the road and one for the lamp glows.
 *
 * Everything that differs between two cars of a design is a number per instance: its matrix, its
 * paint and its four lamp levels. The body shader looks up what a vertex is (`Kind`) and lights
 * the lamps itself, so blinking changes no material. There are no real lights.
 *
 * The meshes hang on a group that sits near the first car, on a coarse grid, and the instance
 * matrices are relative to it: 100 km from the origin the 32-bit numbers on the graphics card
 * would otherwise be several millimetres apart and the cars would shake.
 */

/** Paints, mostly bright: it is a sunny city. No pure red, which is the player's. */
const PAINTS: readonly number[] = [
  0x1377e0, 0xffc21a, 0x18a558, 0xf2f2ee, 0xff6a13, 0x11b5b0, 0xd9dde1, 0x7a3fc4, 0xf0508a, 0x2b3138, 0x7cc51e, 0x0f3f9e, 0x8f1d42,
  0x5cc4f2, 0xefe0bd, 0x8a919a,
];

/** Lamp and road light colours, as they appear on the screen (0 to 1). */
const GLOW = {
  head: [1, 0.93, 0.76],
  tail: [1, 0.1, 0.06],
  signal: [1, 0.52, 0.06],
  pool: [0.34, 0.31, 0.23],
} as const;

/** Largest turn of the front wheels, radians. */
const MAX_STEER = 0.5;
/** Turn signals: seconds for one flash, and the lit share of it. */
const BLINK = 0.72;
const BLINK_ON = 0.52;
/** The group's grid, metres. */
const ANCHOR_GRID = 64;
/** A car found further than this from where it was is a new car, metres. */
const SAME_CAR = 6;
/** Numbers remembered per car between frames: design, paint, x, z, wheel angle, steering. */
const MEMORY = 6;
/** Most glows of one car: two headlamps, two tail lamps, four turn signals. */
const GLOWS = 8;

const TAU = Math.PI * 2;

/** The body material: Phong with the paint, shine and lamps chosen per vertex. */
function bodyMaterial(): THREE.MeshPhongMaterial {
  const material = new THREE.MeshPhongMaterial({ vertexColors: true, specular: 0x8a8a8a, shininess: 70 });
  // The sun-facing side casts the shadow: the bodies have no floor to cast it from behind.
  material.shadowSide = THREE.FrontSide;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute float aKind;
attribute vec4 aLamps; // night, tail and brake, left signal, right signal
varying float vShine;
varying vec3 vLit;`,
      )
      .replace(
        "#include <color_vertex>",
        `int kind = int(aKind + 0.5);
vColor = color;
vShine = 0.12;
vLit = vec3(0.0);
if (kind == ${Kind.paint}) { vColor *= instanceColor; vShine = 0.55; }
else if (kind == ${Kind.glass}) { vShine = 1.5; }
else if (kind == ${Kind.chrome}) { vShine = 0.9; }
else if (kind == ${Kind.head}) { vShine = 1.0; vLit = vec3(3.2, 2.9, 2.3) * aLamps.x; }
else if (kind == ${Kind.tail}) { vShine = 0.6; vColor *= 1.0 - 0.8 * aLamps.y; vLit = vec3(1.25, 0.012, 0.008) * aLamps.y; }
else if (kind == ${Kind.left}) { vShine = 0.6; vLit = vec3(2.0, 0.55, 0.01) * aLamps.z; }
else if (kind == ${Kind.right}) { vShine = 0.6; vLit = vec3(2.0, 0.55, 0.01) * aLamps.w; }
else if (kind == ${Kind.sign}) { vLit = color * (0.25 + 1.0 * aLamps.x); }
else if (kind == ${Kind.room}) { vShine = 1.5; vLit = vec3(0.34, 0.23, 0.10) * aLamps.x; }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vShine;\nvarying vec3 vLit;")
      .replace("#include <specularmap_fragment>", "float specularStrength = vShine;")
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += vLit;");
  };
  material.customProgramCacheKey = () => "traffic-body";
  return material;
}

/** Wheels: the rims take the instance colour, the tyres do not. */
function wheelMaterial(): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aKind;")
      .replace("#include <color_vertex>", `vColor = color;\nif (int(aKind + 0.5) == ${Kind.paint}) vColor *= instanceColor;`);
  };
  material.customProgramCacheKey = () => "traffic-wheel";
  return material;
}

/**
 * Soft spots, coloured per instance (`aTint`: light added, and how much of what is behind is
 * covered). Flat on the road they are contact shadows and headlight pools; as billboards they are
 * lamp glows, which fade as the lamp turns away from the camera. A billboard's instance matrix
 * holds its size in the first column and the way the lamp looks in the third.
 */
function spotMaterial(billboard: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    defines: billboard ? { BILLBOARD: "" } : {},
    uniforms: THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    vertexShader: `
#include <common>
#include <fog_pars_vertex>
attribute vec4 aTint;
varying vec2 vAt;
varying vec4 vTint;
void main() {
  vAt = uv * 2.0 - 1.0;
  vTint = aTint;
#ifdef BILLBOARD
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec3 looks = normalize((modelViewMatrix * vec4(instanceMatrix[2].xyz, 0.0)).xyz);
  float seen = smoothstep(0.0, 0.45, dot(looks, normalize(-mvPosition.xyz)));
  mvPosition.xyz *= 1.0 - 0.12 / max(0.5, -mvPosition.z);
  mvPosition.xy += position.xy * instanceMatrix[0].x * seen;
#else
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
#endif
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
#include <common>
#include <fog_pars_fragment>
varying vec2 vAt;
varying vec4 vTint;
void main() {
  // Shadows are rounded rectangles, lights are round.
  vec2 a = abs(vAt);
  float r = vTint.a > 0.0 ? sqrt(sqrt(a.x * a.x * a.x * a.x + a.y * a.y * a.y * a.y)) : length(vAt);
  float k = 1.0 - min(r, 1.0);
  k = vTint.a > 0.0 ? smoothstep(0.0, 0.5, k) : k * k * (1.0 + 2.0 * r);
#ifdef USE_FOG
  k *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
#endif
  gl_FragColor = vTint * k;
}`,
    fog: true,
    transparent: true,
    depthWrite: false,
    // Light is added, cover takes away: one mesh can hold both.
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    polygonOffset: !billboard,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
}

/** An InstancedMesh with one more value set per instance, filled from the front every frame. */
class Batch {
  readonly mesh: THREE.InstancedMesh;
  readonly matrices: Float32Array;
  /** Paint per instance (three numbers), if the mesh has it. */
  readonly colors: Float32Array | null;
  /** Lamps or tint per instance (four numbers), if the mesh has it. */
  readonly extra: Float32Array | null;
  count = 0;
  private readonly live: { readonly attribute: THREE.InstancedBufferAttribute; readonly size: number }[] = [];

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number, name: string, colored: boolean, extra: string | null) {
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.name = name;
    // The cars are spread over streets and move every frame: a bounding sphere would be wrong.
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.count = 0;
    this.matrices = this.mesh.instanceMatrix.array as Float32Array;
    this.live.push({ attribute: this.mesh.instanceMatrix, size: 16 });
    this.colors = colored ? new Float32Array(capacity * 3) : null;
    if (this.colors) {
      this.mesh.instanceColor = new THREE.InstancedBufferAttribute(this.colors, 3);
      this.live.push({ attribute: this.mesh.instanceColor, size: 3 });
    }
    this.extra = extra ? new Float32Array(capacity * 4) : null;
    if (extra && this.extra) {
      const attribute = new THREE.InstancedBufferAttribute(this.extra, 4);
      geometry.setAttribute(extra, attribute);
      this.live.push({ attribute, size: 4 });
    }
    for (const { attribute } of this.live) attribute.setUsage(THREE.DynamicDrawUsage);
  }

  /** Show the first `count` instances and send only those to the graphics card. */
  commit(): void {
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count === 0) return;
    for (const { attribute, size } of this.live) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, this.count * size);
      attribute.needsUpdate = true;
    }
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}

export class TrafficFleet {
  /** Holds every mesh; already in the scene. */
  readonly group = new THREE.Group();

  private readonly shapes: readonly TrafficShape[];
  private readonly bodies: readonly Batch[];
  private readonly wheels: Batch;
  private readonly ground: Batch;
  private readonly glows: Batch;
  /** Paint and rim colours as linear numbers, three each. */
  private readonly paints: Float32Array;
  private readonly liveries: readonly (Float32Array | null)[];
  private readonly rims: readonly Float32Array[];
  /** Last frame's and this frame's cars, `MEMORY` numbers each (swapped every frame). */
  private before: Float64Array;
  private after: Float64Array;
  private known = 0;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly capacity: number,
  ) {
    this.group.name = "traffic";
    this.shapes = buildShapes();
    const rgb = (hex: number): Float32Array => new Float32Array(new THREE.Color(hex).toArray());
    this.paints = new Float32Array(PAINTS.flatMap((hex) => new THREE.Color(hex).toArray()));
    this.liveries = this.shapes.map((s) => (s.livery === null ? null : rgb(s.livery)));
    this.rims = this.shapes.map((s) => rgb(s.rim));
    this.before = new Float64Array(capacity * MEMORY);
    this.after = new Float64Array(capacity * MEMORY);

    const material = bodyMaterial();
    this.bodies = this.shapes.map((s, i) => {
      const batch = new Batch(s.body, material, capacity, `traffic-${TRAFFIC_DESIGNS[i]!.id}`, true, "aLamps");
      batch.mesh.castShadow = true;
      return batch;
    });
    // The arches hide the wheels' own shadows, so they cast none.
    this.wheels = new Batch(wheelGeometry(), wheelMaterial(), capacity * 4, "traffic-wheels", true, null);
    const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.ground = new Batch(flat, spotMaterial(false), capacity * 2, "traffic-ground", false, "aTint");
    this.ground.mesh.renderOrder = 1;
    this.glows = new Batch(new THREE.PlaneGeometry(1, 1), spotMaterial(true), capacity * GLOWS, "traffic-glows", false, "aTint");
    this.glows.mesh.renderOrder = 3;
    for (const b of this.batches()) this.group.add(b.mesh);
    scene.add(this.group);
  }

  /** Pose all cars for one frame. `dt` in seconds, `now` the frame time in milliseconds. */
  update(dt: number, now: number, cars: readonly TrafficCarView[], night: boolean): void {
    if (this.disposed) return;
    for (const b of this.bodies) b.count = 0;
    this.wheels.count = this.ground.count = this.glows.count = 0;
    const first = cars[0];
    if (first) {
      this.group.position.set(Math.round(first.x / ANCHOR_GRID) * ANCHOR_GRID, 0, Math.round(first.z / ANCHOR_GRID) * ANCHOR_GRID);
    }
    const count = Math.min(cars.length, this.capacity);
    for (let i = 0; i < count; i += 1) this.place(cars[i]!, i, Math.max(0, dt), now / 1000, night);
    const swap = this.before;
    this.before = this.after;
    this.after = swap;
    this.known = count;
    for (const b of this.bodies) b.commit();
    this.wheels.commit();
    this.ground.commit();
    this.glows.commit();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.group);
    for (const b of this.batches()) b.dispose();
  }

  private batches(): Batch[] {
    return [...this.bodies, this.wheels, this.ground, this.glows];
  }

  /**
   * Where this car was in last frame's list, or -1. The list has no names and may change its order,
   * so a car is known by its design and paint and by not having moved far; it is usually in the
   * same place as before, which is tried first.
   */
  private find(car: TrafficCarView, i: number): number {
    if (i < this.known && this.isSame(car, i)) return i;
    for (let j = 0; j < this.known; j += 1) if (this.isSame(car, j)) return j;
    return -1;
  }

  private isSame(car: TrafficCarView, j: number): boolean {
    const m = this.before;
    const at = j * MEMORY;
    return (
      m[at] === car.design &&
      m[at + 1] === car.paint &&
      Math.abs(m[at + 2]! - car.x) < SAME_CAR &&
      Math.abs(m[at + 3]! - car.z) < SAME_CAR
    );
  }

  private place(car: TrafficCarView, i: number, dt: number, seconds: number, night: boolean): void {
    const design = this.shapes[car.design] ? car.design : 0;
    const shape = this.shapes[design]!;
    const size = TRAFFIC_DESIGNS[design]!;
    const x = car.x - this.group.position.x;
    const z = car.z - this.group.position.z;
    const y = car.height;
    // rotation.y is the heading turned round, as for the player's car.
    const cos = Math.cos(car.heading);
    const sin = Math.sin(car.heading);

    // The wheels carry on from where they were.
    const old = this.find(car, i);
    const m = this.before;
    let rolled = old < 0 ? car.paint * TAU : m[old * MEMORY + 4]!;
    let steer = old < 0 ? car.steer : m[old * MEMORY + 5]!;
    rolled = (rolled + (car.speed / shape.wheelRadius) * dt) % TAU;
    steer += (Math.max(-1, Math.min(1, car.steer)) - steer) * (1 - Math.exp(-dt * 10));
    const memo = this.after;
    const at = i * MEMORY;
    memo[at] = car.design;
    memo[at + 1] = car.paint;
    memo[at + 2] = car.x;
    memo[at + 3] = car.z;
    memo[at + 4] = rolled;
    memo[at + 5] = steer;

    // Body, paint and lamps. Each car blinks in its own time.
    const phase = seconds / BLINK + car.paint * 7.3;
    const lit = phase - Math.floor(phase) < BLINK_ON;
    const left = lit && (car.crashed || car.signal < 0);
    const right = lit && (car.crashed || car.signal > 0);
    const braking = car.braking && !car.crashed;
    const body = this.bodies[design]!;
    const n = body.count;
    body.count += 1;
    this.turn(body.matrices, n * 16, cos, sin, 1, 1, x, y, z);
    const livery = this.liveries[design];
    const pick = livery ? 0 : Math.min(PAINTS.length - 1, Math.max(0, Math.floor(car.paint * PAINTS.length))) * 3;
    const paint = livery ?? this.paints;
    const colors = body.colors!;
    for (let c = 0; c < 3; c += 1) colors[n * 3 + c] = paint[pick + c]!;
    const lamps = body.extra!;
    lamps[n * 4] = night ? 1 : 0;
    lamps[n * 4 + 1] = braking ? 1 : night ? 0.4 : 0;
    lamps[n * 4 + 2] = left ? 1 : 0;
    lamps[n * 4 + 3] = right ? 1 : 0;

    // Wheels.
    for (let w = 0; w < 4; w += 1) {
      const side = w % 2 === 0 ? 1 : -1;
      const front = w < 2;
      this.wheel(shape, x, y, z, cos, sin, side, shape.axles[front ? 0 : 1]!, front ? steer * MAX_STEER : 0, car.heading, rolled, this.rims[design]!);
    }

    // On the road: the soft shadow, and at night the light of the headlamps.
    this.spot(x, y + 0.05, z, cos, sin, size.width + 0.75, size.length + 0.75, 0, night ? 0.5 : 0.62);
    if (night) {
      const ahead = size.length / 2 + 4.2;
      this.spot(x + sin * ahead, y + 0.06, z - cos * ahead, cos, sin, 5, 9.5, 1, 0);
    }

    // Glows. By day only the lamps that say something, and faint.
    const { head, tail } = shape;
    const big = size.width > 2.2 ? 1.25 : 1;
    if (night) this.pair(x, y, z, cos, sin, head, -1, 1.15 * big, GLOW.head, 0.85);
    if (night || braking) {
      const strength = night ? (braking ? 0.9 : 0.4) : 0.35;
      this.pair(x, y, z, cos, sin, tail, 1, (braking ? 1.0 : 0.65) * big, GLOW.tail, strength);
    }
    if (left || right) {
      const strength = night ? 0.8 : 0.4;
      for (let s = left ? -1 : 1; s <= (right ? 1 : -1); s += 2) {
        this.glow(x, y, z, cos, sin, s * (head.x + 0.1), head.y, head.z, -1, 0.7 * big, GLOW.signal, strength);
        this.glow(x, y, z, cos, sin, s * tail.x, tail.y - 0.1, tail.z, 1, 0.7 * big, GLOW.signal, strength);
      }
    }
  }

  /** Write a matrix that turns by the heading, scales in x and z and moves to (x, y, z). */
  private turn(out: Float32Array, o: number, cos: number, sin: number, sx: number, sz: number, x: number, y: number, z: number): void {
    out[o] = cos * sx;
    out[o + 1] = 0;
    out[o + 2] = sin * sx;
    out[o + 3] = 0;
    out[o + 4] = 0;
    out[o + 5] = 1;
    out[o + 6] = 0;
    out[o + 7] = 0;
    out[o + 8] = -sin * sz;
    out[o + 9] = 0;
    out[o + 10] = cos * sz;
    out[o + 11] = 0;
    out[o + 12] = x;
    out[o + 13] = y;
    out[o + 14] = z;
    out[o + 15] = 1;
  }

  private wheel(
    shape: TrafficShape,
    x: number,
    y: number,
    z: number,
    cos: number,
    sin: number,
    side: number,
    axle: number,
    steer: number,
    heading: number,
    rolled: number,
    rim: Float32Array,
  ): void {
    const batch = this.wheels;
    const n = batch.count;
    batch.count += 1;
    const r = shape.wheelRadius;
    const lx = side * shape.wheelX;
    // The left wheels are turned half round so that their rims face out; they then roll the other way.
    const yaw = -(heading + steer) + (side < 0 ? Math.PI : 0);
    const spin = -side * rolled;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cs = Math.cos(spin);
    const ss = Math.sin(spin);
    const out = batch.matrices;
    const o = n * 16;
    out[o] = cy * shape.wheelWidth;
    out[o + 1] = 0;
    out[o + 2] = -sy * shape.wheelWidth;
    out[o + 3] = 0;
    out[o + 4] = sy * ss * r;
    out[o + 5] = cs * r;
    out[o + 6] = cy * ss * r;
    out[o + 7] = 0;
    out[o + 8] = sy * cs * r;
    out[o + 9] = -ss * r;
    out[o + 10] = cy * cs * r;
    out[o + 11] = 0;
    out[o + 12] = x + lx * cos - axle * sin;
    out[o + 13] = y + r;
    out[o + 14] = z + lx * sin + axle * cos;
    out[o + 15] = 1;
    batch.colors!.set(rim, n * 3);
  }

  /** A soft spot on the road: `light` 1 adds light, `cover` darkens. */
  private spot(x: number, y: number, z: number, cos: number, sin: number, w: number, d: number, light: number, cover: number): void {
    const batch = this.ground;
    const n = batch.count;
    batch.count += 1;
    this.turn(batch.matrices, n * 16, cos, sin, w, d, x, y, z);
    this.tint(batch, n, GLOW.pool, light, cover);
  }

  private tint(batch: Batch, n: number, color: readonly [number, number, number], strength: number, cover: number): void {
    const t = batch.extra!;
    t[n * 4] = color[0] * strength;
    t[n * 4 + 1] = color[1] * strength;
    t[n * 4 + 2] = color[2] * strength;
    t[n * 4 + 3] = cover;
  }

  private pair(
    x: number,
    y: number,
    z: number,
    cos: number,
    sin: number,
    lamp: LampSpot,
    end: number,
    size: number,
    color: readonly [number, number, number],
    strength: number,
  ): void {
    this.glow(x, y, z, cos, sin, -lamp.x, lamp.y, lamp.z, end, size, color, strength);
    this.glow(x, y, z, cos, sin, lamp.x, lamp.y, lamp.z, end, size, color, strength);
  }

  /** A lamp glow at (lx, ly, lz) on the car, looking forwards (`end` -1) or back (1). */
  private glow(
    x: number,
    y: number,
    z: number,
    cos: number,
    sin: number,
    lx: number,
    ly: number,
    lz: number,
    end: number,
    size: number,
    color: readonly [number, number, number],
    strength: number,
  ): void {
    const batch = this.glows;
    const n = batch.count;
    batch.count += 1;
    this.turn(batch.matrices, n * 16, cos, sin, 1, end, x + lx * cos - lz * sin, y + ly, z + lx * sin + lz * cos);
    batch.matrices[n * 16] = size;
    this.tint(batch, n, color, strength, 0);
  }
}
