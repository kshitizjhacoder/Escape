import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GameConfig } from "../core/GameConfig";
import { between, seededRandom } from "./Random";

const s = GameConfig.scene;

/** Radius of the sky dome and the cloud ring, in metres. Inside the mirror camera's far plane (400 m). */
export const SKY_RADIUS = 300;
const CLOUD_RADIUS = 285;

/** Direction towards the sun (unit vector), from `GameConfig.scene`. */
export function sunDirection(): THREE.Vector3 {
  const c = Math.cos(s.sunElevation);
  return new THREE.Vector3(-Math.sin(s.sunAzimuth) * c, Math.sin(s.sunElevation), -Math.cos(s.sunAzimuth) * c);
}

const VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// Gradient from the horizon haze to a deep blue zenith, a sun disc with a soft glow, and stars at
// night. Colours are linear; the output is not tone mapped, so the horizon matches the fog exactly.
const FRAGMENT = /* glsl */ `
uniform vec3 zenith;
uniform vec3 horizon;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform float sunSize;
uniform float glow;
uniform float stars;
varying vec3 vDir;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 d = normalize(vDir);
  float up = clamp(d.y, 0.0, 1.0);
  vec3 col = mix(horizon, zenith, pow(up, 0.55));
  float c = max(dot(d, sunDir), 0.0);
  col += sunColor * glow * (pow(c, 6.0) * 0.18 + pow(c, 60.0) * 0.45);
  float disc = smoothstep(cos(sunSize), cos(sunSize * 0.8), c);
  col = mix(col, sunColor * 1.4, disc);
  if (stars > 0.0 && d.y > 0.05) {
    vec3 cell = floor(d * 220.0);
    float h = hash(cell);
    col += vec3(stars * step(0.9975, h) * (0.5 + 0.5 * fract(h * 97.0)));
  }
  gl_FragColor = vec4(min(col, vec3(1.0)), 1.0);
  #include <colorspace_fragment>
}
`;

/**
 * The sky: a dome with a blue gradient, the sun and its glow, and a ring of low-poly clouds that
 * drift slowly. Both are centred on whichever camera draws them (the driver's or the mirrors'),
 * so the sky has no edge. The dome is drawn first without depth, so everything else covers it.
 * Two draw calls.
 */
export class Sky {
  readonly group = new THREE.Group();
  private readonly dome: THREE.Mesh;
  private readonly clouds: THREE.Mesh;
  private readonly uniforms: {
    zenith: { value: THREE.Color };
    horizon: { value: THREE.Color };
    sunDir: { value: THREE.Vector3 };
    sunColor: { value: THREE.Color };
    sunSize: { value: number };
    glow: { value: number };
    stars: { value: number };
  };
  private readonly cloudMaterial: THREE.MeshBasicMaterial;
  private readonly start = typeof performance === "undefined" ? 0 : performance.now();

  constructor() {
    const sun = sunDirection();
    this.uniforms = {
      zenith: { value: new THREE.Color(s.skyZenith) },
      horizon: { value: new THREE.Color(GameConfig.world.skyColor) },
      sunDir: { value: sun },
      sunColor: { value: new THREE.Color(0xfff3d8) },
      sunSize: { value: 0.035 },
      glow: { value: 1 },
      stars: { value: 0 },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: false,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 32, 16), material);
    this.dome.name = "sky";
    this.dome.renderOrder = -2;

    this.cloudMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, toneMapped: false });
    this.clouds = new THREE.Mesh(buildClouds(sun), this.cloudMaterial);
    this.clouds.name = "clouds";
    this.clouds.renderOrder = -1;

    for (const mesh of [this.dome, this.clouds]) {
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.group.add(mesh);
    }
    const spin = new THREE.Matrix4();
    // Follow the camera: the sky is always the same distance away, whoever looks at it.
    this.dome.onBeforeRender = (_r, _s, camera) => {
      const e = camera.matrixWorld.elements;
      this.dome.matrixWorld.makeTranslation(e[12] as number, e[13] as number, e[14] as number);
    };
    this.clouds.onBeforeRender = (_r, _s, camera) => {
      const e = camera.matrixWorld.elements;
      const now = typeof performance === "undefined" ? 0 : performance.now();
      spin.makeRotationY(((now - this.start) / 1000) * s.cloudDrift);
      this.clouds.matrixWorld.makeTranslation(e[12] as number, e[13] as number, e[14] as number).multiply(spin);
    };
  }

  /** Day: blue sky, sun and white clouds. Night: dark sky with stars, a pale moon and dim clouds. */
  setNight(night: boolean): void {
    const u = this.uniforms;
    u.zenith.value.setHex(night ? s.nightZenith : s.skyZenith);
    u.horizon.value.setHex(night ? s.nightHorizon : GameConfig.world.skyColor);
    u.sunColor.value.setHex(night ? 0xc8d4ee : 0xfff3d8);
    u.sunSize.value = night ? 0.02 : 0.035;
    u.glow.value = night ? 0.15 : 1;
    u.stars.value = night ? 0.9 : 0;
    this.cloudMaterial.color.setHex(night ? 0x1c2638 : 0xffffff);
  }
}

/** A ring of puffy low-poly clouds (merged into one mesh), shaded from the sun with vertex colours. */
function buildClouds(sun: THREE.Vector3): THREE.BufferGeometry {
  const random = seededRandom(0xc10d5);
  const parts: THREE.BufferGeometry[] = [];
  const top = new THREE.Color(0xffffff);
  const bottom = new THREE.Color(0xc9d6e6);
  const shade = new THREE.Color();
  for (let i = 0; i < s.cloudCount; i += 1) {
    const azimuth = (i / s.cloudCount) * Math.PI * 2 + between(random, -0.25, 0.25);
    const elevation = between(random, 0.2, 0.5);
    const cx = Math.sin(azimuth) * Math.cos(elevation) * CLOUD_RADIUS;
    const cy = Math.sin(elevation) * CLOUD_RADIUS;
    const cz = Math.cos(azimuth) * Math.cos(elevation) * CLOUD_RADIUS;
    const size = between(random, 9, 15);
    const puffs = 4 + Math.floor(random() * 4);
    for (let p = 0; p < puffs; p += 1) {
      const along = (p / (puffs - 1) - 0.5) * size * 3.2;
      const r = size * between(random, 0.55, 1) * (1 - Math.abs(p / (puffs - 1) - 0.5) * 0.7);
      const puff = new THREE.IcosahedronGeometry(r, 1);
      puff.scale(1.25, 0.6, 1);
      // Spread the puffs sideways (across the line of sight) and lift the middle ones.
      puff.translate(along, between(random, -0.1, 0.35) * r, between(random, -0.3, 0.3) * r);
      puff.rotateY(azimuth);
      puff.translate(cx, cy, cz);
      parts.push(puff.index ? puff.toNonIndexed() : puff);
    }
  }
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  const normal = geometry.getAttribute("normal");
  const position = geometry.getAttribute("position");
  const colours = new Float32Array(position.count * 3);
  for (let v = 0; v < position.count; v += 1) {
    const nx = normal.getX(v);
    const ny = normal.getY(v);
    const nz = normal.getZ(v);
    // Sunlit side bright white, the underside a soft blue-grey.
    const lit = Math.max(0, nx * sun.x + ny * sun.y + nz * sun.z);
    const t = Math.min(1, Math.max(0, 0.55 + ny * 0.35 + lit * 0.35));
    shade.copy(bottom).lerp(top, t);
    colours[v * 3] = shade.r;
    colours[v * 3 + 1] = shade.g;
    colours[v * 3 + 2] = shade.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colours, 3));
  return geometry;
}
