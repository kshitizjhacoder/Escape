import * as THREE from "three";
import { exposeDebugSnapshot } from "./core/DebugHooks";
import { GameConfig } from "./core/GameConfig";
import { FixedTimestepLoop } from "./core/GameLoop";
import { InputManager } from "./core/InputManager";
import { SceneManager } from "./core/SceneManager";
import { PlayerVehicle } from "./vehicle/PlayerVehicle";
import { stepVehicle, type VehicleState } from "./vehicle/VehiclePhysics";

/** Flat test world: ground, a road along Z, and light. No obstacles yet. */
function buildTestWorld(scene: THREE.Scene): void {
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

  const sun = new THREE.DirectionalLight(0xffffff, 1.0);
  sun.position.set(20, 40, 10);
  scene.add(sun);
  scene.add(new THREE.AmbientLight(0xffffff, 0.4));
}

/**
 * Chase camera behind the car. Temporary: the cockpit camera replaces it in the next feature.
 * Forward in physics is (sin heading, -cos heading) on the ground plane.
 */
function placeChaseCamera(camera: THREE.PerspectiveCamera, car: VehicleState): void {
  const forwardX = Math.sin(car.heading);
  const forwardZ = -Math.cos(car.heading);
  camera.position.set(car.x - forwardX * 8, 3, car.z - forwardZ * 8);
  camera.lookAt(car.x + forwardX * 2, 0.8, car.z + forwardZ * 2);
}

function start(): void {
  const container = document.getElementById("game");
  const fpsLabel = document.getElementById("fps");
  if (!container || !fpsLabel) {
    throw new Error("Missing #game or #fps element in index.html");
  }

  const view = new SceneManager(container);
  buildTestWorld(view.scene);
  const vehicle = new PlayerVehicle(view.scene);
  const input = new InputManager(window);
  exposeDebugSnapshot(() => ({ ...vehicle.currentState }));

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

    if (input.consumeResetRequest()) {
      vehicle.reset();
    }

    // Fixed-step simulation: the car advances exactly one physics step per tick.
    const steps = loop.advance(frameSeconds);
    for (let i = 0; i < steps; i += 1) {
      vehicle.setState(
        stepVehicle(vehicle.currentState, input.readVehicleInput(), GameConfig.physicsStep),
      );
    }

    placeChaseCamera(view.camera, vehicle.currentState);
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
