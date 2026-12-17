import * as THREE from "three";
import { GameConfig } from "../core/GameConfig";

/**
 * Rear-view and side mirrors.
 *
 * One camera on the car looks backwards and renders a wide 4:1 image into a texture.
 * Each mirror glass shows one slice of that image:
 *   - the camera looks backwards, so the car's right side is on the image's left (u near 0)
 *     and the car's left side is on the image's right (u near 1);
 *   - a mirror flips left and right, so each slice is shown flipped (see `mirrorU`).
 *
 * The camera sees only layer 0 (the world). The cockpit, including the mirror glass,
 * is on layer 1, so the mirrors never render themselves (no feedback loop) and the
 * cockpit does not hide the view behind.
 */

/** The part of the mirror texture a mirror glass shows, in texture coordinates (0 to 1). */
export interface MirrorSpan {
  readonly uStart: number;
  readonly uEnd: number;
  readonly vStart: number;
  readonly vEnd: number;
}

/**
 * Slices of the mirror texture. Each slice's shape matches its glass, so the image is not
 * stretched: side glass 0.20 × 0.13 m, rear glass 0.27 × 0.075 m.
 */
export const MIRROR_SPANS = {
  /** Behind and to the right of the car. */
  right: { uStart: 0.0, uEnd: 0.3, vStart: 0.12, vEnd: 0.88 },
  /** Straight behind the car. */
  rear: { uStart: 0.33, uEnd: 0.67, vStart: 0.36, vEnd: 0.74 },
  /** Behind and to the left of the car. */
  left: { uStart: 0.7, uEnd: 1.0, vStart: 0.12, vEnd: 0.88 },
} as const satisfies Record<string, MirrorSpan>;

/**
 * Map a glass's horizontal texture coordinate `u` (0 = the driver's left edge of the glass)
 * into the slice from `uStart` to `uEnd`, flipped like a mirror.
 * The glass's left edge shows the slice's right end, which is further to the car's left.
 */
export function mirrorU(u: number, uStart: number, uEnd: number): number {
  return uEnd - u * (uEnd - uStart);
}

/** Set a mirror glass geometry's texture coordinates to show one slice of the mirror image. */
export function applyMirrorSpan(geometry: THREE.BufferGeometry, span: MirrorSpan): void {
  const uv = geometry.getAttribute("uv");
  if (!uv) {
    throw new Error("Mirror glass geometry has no uv attribute");
  }
  for (let i = 0; i < uv.count; i += 1) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    uv.setXY(i, mirrorU(u, span.uStart, span.uEnd), span.vStart + v * (span.vEnd - span.vStart));
  }
  uv.needsUpdate = true;
}

/** The world layer. The mirror camera sees only this layer. */
export const WORLD_LAYER = 0;

export class RearViewMirrors {
  /** The rear-facing camera. Exposed for tests. */
  readonly camera: THREE.PerspectiveCamera;

  private readonly target: THREE.WebGLRenderTarget;
  private frameCounter = 0;
  private rendered = 0;

  constructor() {
    const m = GameConfig.mirrors;
    this.target = new THREE.WebGLRenderTarget(m.textureWidth, m.textureHeight, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    });
    this.camera = new THREE.PerspectiveCamera(
      m.fov,
      m.textureWidth / m.textureHeight,
      GameConfig.cameraNear,
      m.far,
    );
    this.camera.layers.set(WORLD_LAYER);
    // Turn around first (yaw), then tilt down, so the tilt is about the camera's own sideways axis.
    this.camera.rotation.order = "YXZ";
  }

  /** The image the mirror glasses show. */
  get texture(): THREE.Texture {
    return this.target.texture;
  }

  /** How many times the mirror view has been drawn. Used by the debug hook. */
  get renderCount(): number {
    return this.rendered;
  }

  /** Attach the rear camera to the car, above and behind the driver, looking backwards. */
  mountTo(car: THREE.Object3D): void {
    const m = GameConfig.mirrors;
    car.add(this.camera);
    this.camera.position.set(0, m.cameraHeight, m.cameraBack);
    this.camera.rotation.set(m.cameraPitch, Math.PI, 0);
  }

  /**
   * Draw the mirror view, but only every `updateEveryFrames` calls. Call once per frame,
   * before the main render. Returns true when it drew.
   */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene): boolean {
    const due = this.frameCounter % GameConfig.mirrors.updateEveryFrames === 0;
    this.frameCounter += 1;
    if (!due) {
      return false;
    }
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.render(scene, this.camera);
    renderer.setRenderTarget(previous);
    this.rendered += 1;
    return true;
  }

  dispose(): void {
    this.target.dispose();
  }
}
