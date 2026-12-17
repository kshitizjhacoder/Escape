import * as THREE from "three";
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
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x87a7c4);

    this.camera = new THREE.PerspectiveCamera(
      GameConfig.cameraFov,
      window.innerWidth / window.innerHeight,
      GameConfig.cameraNear,
      GameConfig.cameraFar,
    );

    window.addEventListener("resize", this.handleResize);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    window.removeEventListener("resize", this.handleResize);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private readonly handleResize = (): void => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  };
}
