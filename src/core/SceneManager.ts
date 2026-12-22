import * as THREE from "three";
import { verticalFovFor } from "./CameraFov";
import { GameConfig } from "./GameConfig";

/**
 * Owns the Three.js renderer, scene and camera for the game.
 * Keeps rendering code in one place so simulation code never touches the renderer.
 */
export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio, GameConfig.maxPixelRatio),
    );
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // Filmic tone mapping keeps the bright sunlight from washing out; sRGB output.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = GameConfig.scene.exposure;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Sun shadows (the light and its shadow camera are set up by the world). The shadow map is
    // redrawn once per frame, by the main render only, not again for the mirror camera.
    this.renderer.shadowMap.enabled = GameConfig.scene.shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // Sky colour and fog are set by the world (src/world/CityWorld.ts).
    this.scene.background = new THREE.Color(GameConfig.world.skyColor);

    const aspect = window.innerWidth / window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(
      verticalFovFor(aspect),
      aspect,
      GameConfig.cameraNear,
      GameConfig.cameraFar,
    );

    window.addEventListener("resize", this.handleResize);
  }

  render(): void {
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
  }

  /** Let every mesh of `object` (e.g. the player's car) cast sun shadows. */
  castShadows(object: THREE.Object3D): void {
    object.traverse((child) => {
      if (child instanceof THREE.Mesh) child.castShadow = true;
    });
  }

  dispose(): void {
    window.removeEventListener("resize", this.handleResize);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private readonly handleResize = (): void => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.fov = verticalFovFor(this.camera.aspect);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  };
}
