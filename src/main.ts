import * as THREE from "three";
import { GameConfig } from "./core/GameConfig";
import { FixedTimestepLoop } from "./core/GameLoop";
import { SceneManager } from "./core/SceneManager";

/**
 * Phase 0: a runnable Three.js scene.
 * Shows a flat ground, a test road strip and a placeholder box where the car will go.
 * No gameplay yet.
 */
function buildTestScene(scene: THREE.Scene): void {
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400),
    new THREE.MeshLambertMaterial({ color: 0x4f7a3a }),
  );
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  // Flat test road along the Z axis (the vertical slice driving surface).
  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(12, 400),
    new THREE.MeshLambertMaterial({ color: 0x333333 }),
  );
  road.rotation.x = -Math.PI / 2;
  road.position.y = 0.01;
  scene.add(road);

  // Placeholder for the player car. Replaced in the vehicle phase.
  const placeholderCar = new THREE.Mesh(
    new THREE.BoxGeometry(2, 1, 4),
    new THREE.MeshLambertMaterial({ color: 0xc0392b }),
  );
  placeholderCar.position.set(0, 0.5, 0);
  scene.add(placeholderCar);

  const sun = new THREE.DirectionalLight(0xffffff, 1.0);
  sun.position.set(20, 40, 10);
  scene.add(sun);
  scene.add(new THREE.AmbientLight(0xffffff, 0.4));
}

function start(): void {
  const container = document.getElementById("game");
  const fpsLabel = document.getElementById("fps");
  if (!container || !fpsLabel) {
    throw new Error("Missing #game or #fps element in index.html");
  }

  const view = new SceneManager(container);
  buildTestScene(view.scene);
  view.camera.position.set(0, 3, 10);
  view.camera.lookAt(0, 0.5, 0);

  const loop = new FixedTimestepLoop(GameConfig.physicsStep, GameConfig.maxFrameTime);
  // Start times are set from the first animation-frame timestamp, not from
  // performance.now(), which can be later than that timestamp and would give
  // a negative frame time.
  let lastTime: number | null = null;
  let fpsFrames = 0;
  let fpsWindowStart = 0;

  const frame = (now: number): void => {
    if (lastTime === null) {
      lastTime = now;
      fpsWindowStart = now;
    }
    const frameSeconds = (now - lastTime) / 1000;
    lastTime = now;

    // Fixed-step simulation. No physics yet: the vehicle phase adds the step body.
    const steps = loop.advance(frameSeconds);
    if (steps > 0) {
      // Each of the `steps` fixed updates runs here in the vehicle phase.
    }

    view.render();

    fpsFrames += 1;
    if (now - fpsWindowStart >= 500) {
      const fps = (fpsFrames * 1000) / (now - fpsWindowStart);
      fpsLabel.textContent = `FPS: ${fps.toFixed(0)}`;
      fpsFrames = 0;
      fpsWindowStart = now;
    }

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start();
