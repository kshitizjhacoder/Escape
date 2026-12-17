import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GameConfig } from "../../src/core/GameConfig";
import { applyMirrorSpan, MIRROR_SPANS, mirrorU, RearViewMirrors, WORLD_LAYER } from "../../src/vehicle/Mirrors";

describe("mirrorU", () => {
  it("flips the slice like a mirror: the glass's left edge shows the slice's right end", () => {
    expect(mirrorU(0, 0.7, 1.0)).toBeCloseTo(1.0, 10);
    expect(mirrorU(1, 0.7, 1.0)).toBeCloseTo(0.7, 10);
    expect(mirrorU(0.5, 0.7, 1.0)).toBeCloseTo(0.85, 10);
  });
});

describe("mirror slices", () => {
  it("stay inside the texture and do not overlap", () => {
    const spans = [MIRROR_SPANS.right, MIRROR_SPANS.rear, MIRROR_SPANS.left];
    for (const s of spans) {
      expect(s.uStart).toBeGreaterThanOrEqual(0);
      expect(s.uEnd).toBeLessThanOrEqual(1);
      expect(s.vStart).toBeGreaterThanOrEqual(0);
      expect(s.vEnd).toBeLessThanOrEqual(1);
      expect(s.uEnd).toBeGreaterThan(s.uStart);
      expect(s.vEnd).toBeGreaterThan(s.vStart);
    }
    expect(MIRROR_SPANS.right.uEnd).toBeLessThanOrEqual(MIRROR_SPANS.rear.uStart);
    expect(MIRROR_SPANS.rear.uEnd).toBeLessThanOrEqual(MIRROR_SPANS.left.uStart);
  });

  it("match the glass shapes, so the image is not stretched", () => {
    const textureAspect = GameConfig.mirrors.textureWidth / GameConfig.mirrors.textureHeight;
    const aspect = (s: { uStart: number; uEnd: number; vStart: number; vEnd: number }): number =>
      ((s.uEnd - s.uStart) * textureAspect) / (s.vEnd - s.vStart);
    // Glass sizes from Cockpit.ts: side 0.20 × 0.13 m, rear 0.27 × 0.075 m.
    expect(aspect(MIRROR_SPANS.left) / (0.2 / 0.13)).toBeCloseTo(1, 1);
    expect(aspect(MIRROR_SPANS.right) / (0.2 / 0.13)).toBeCloseTo(1, 1);
    expect(aspect(MIRROR_SPANS.rear) / (0.27 / 0.075)).toBeCloseTo(1, 1);
  });

  it("put the car's left side in the left mirror (camera looks backwards, so left is on the image's right)", () => {
    expect(MIRROR_SPANS.left.uStart).toBeGreaterThan(0.5);
    expect(MIRROR_SPANS.right.uEnd).toBeLessThan(0.5);
  });
});

describe("applyMirrorSpan", () => {
  it("remaps a plane's corners into the flipped slice", () => {
    const geometry = new THREE.PlaneGeometry(0.2, 0.13);
    applyMirrorSpan(geometry, MIRROR_SPANS.left);
    const uv = geometry.getAttribute("uv");
    const position = geometry.getAttribute("position");
    for (let i = 0; i < uv.count; i += 1) {
      const isLeftEdge = position.getX(i) < 0;
      const isTopEdge = position.getY(i) > 0;
      expect(uv.getX(i)).toBeCloseTo(isLeftEdge ? MIRROR_SPANS.left.uEnd : MIRROR_SPANS.left.uStart, 6);
      expect(uv.getY(i)).toBeCloseTo(isTopEdge ? MIRROR_SPANS.left.vEnd : MIRROR_SPANS.left.vStart, 6);
    }
  });
});

describe("RearViewMirrors", () => {
  it("mounts a camera behind the driver that looks backwards", () => {
    const car = new THREE.Group();
    const mirrors = new RearViewMirrors();
    mirrors.mountTo(car);
    car.updateMatrixWorld(true);

    const position = mirrors.camera.getWorldPosition(new THREE.Vector3());
    const direction = mirrors.camera.getWorldDirection(new THREE.Vector3());
    expect(position.z).toBeGreaterThan(0);
    expect(position.y).toBeCloseTo(GameConfig.mirrors.cameraHeight, 5);
    // The car faces -Z, so backwards is +Z.
    expect(direction.z).toBeGreaterThan(0.95);
    // Tilted slightly down.
    expect(direction.y).toBeLessThan(0);
  });

  it("follows the car when it turns", () => {
    const car = new THREE.Group();
    const mirrors = new RearViewMirrors();
    mirrors.mountTo(car);
    car.rotation.y = -Math.PI / 2; // heading +90 degrees: the car faces +X, so backwards is -X
    car.updateMatrixWorld(true);
    expect(mirrors.camera.getWorldDirection(new THREE.Vector3()).x).toBeLessThan(-0.95);
  });

  it("sees only the world layer", () => {
    const mirrors = new RearViewMirrors();
    const world = new THREE.Layers();
    world.set(WORLD_LAYER);
    expect(mirrors.camera.layers.test(world)).toBe(true);
    expect(mirrors.camera.layers.isEnabled(1)).toBe(false);
  });

  it("draws once every few frames and restores the screen as the render target", () => {
    const mirrors = new RearViewMirrors();
    const targets: Array<THREE.WebGLRenderTarget | null> = [];
    let draws = 0;
    let current: THREE.WebGLRenderTarget | null = null;
    const fakeRenderer = {
      getRenderTarget: () => current,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => {
        current = t;
        targets.push(t);
      },
      render: () => {
        draws += 1;
        expect(current).not.toBeNull();
      },
    } as unknown as THREE.WebGLRenderer;

    const every = GameConfig.mirrors.updateEveryFrames;
    const frames = every * 5;
    for (let i = 0; i < frames; i += 1) {
      mirrors.render(fakeRenderer, new THREE.Scene());
    }
    expect(draws).toBe(5);
    expect(mirrors.renderCount).toBe(5);
    expect(current).toBeNull();
    expect(targets.at(-1)).toBeNull();
  });
});
