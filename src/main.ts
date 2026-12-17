import * as THREE from "three";
import { exposeDebugSnapshot } from "./core/DebugHooks";
import { GameConfig } from "./core/GameConfig";
import { FixedTimestepLoop } from "./core/GameLoop";
import { InputManager } from "./core/InputManager";
import { SceneManager } from "./core/SceneManager";
import { Cockpit } from "./vehicle/Cockpit";
import { PlayerVehicle } from "./vehicle/PlayerVehicle";
import { VehicleCamera } from "./vehicle/VehicleCamera";
import { stepVehicle } from "./vehicle/VehiclePhysics";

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

function start(): void {
  const container = document.getElementById("game");
  const fpsLabel = document.getElementById("fps");
  if (!container || !fpsLabel) {
    throw new Error("Missing #game or #fps element in index.html");
  }

  const view = new SceneManager(container);
  buildTestWorld(view.scene);

  // The car, its cockpit, and the cockpit camera mounted at the driver's eyes.
  const vehicle = new PlayerVehicle(view.scene);
  const cockpit = new Cockpit();
  vehicle.object.add(cockpit.group);
  const vehicleCamera = new VehicleCamera(view.camera);
  vehicleCamera.mountTo(vehicle.object);

  const input = new InputManager(window);
  const cameraWorld = new THREE.Vector3();
  exposeDebugSnapshot(() => {
    view.camera.getWorldPosition(cameraWorld);
    return {
      ...vehicle.currentState,
      cameraX: cameraWorld.x,
      cameraY: cameraWorld.y,
      cameraZ: cameraWorld.z,
      lookYaw: vehicleCamera.currentLookYaw,
    };
  });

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

    // Per-frame visuals: steering wheel, look-around and sway.
    const drive = input.readVehicleInput();
    cockpit.setSteer(drive.steer);
    vehicleCamera.update(
      frameSeconds,
      vehicle.currentState,
      drive.steer,
      input.isLookHeld(),
      GameConfig.vehicle.maxForwardSpeed,
    );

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
