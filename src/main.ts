import * as THREE from "three";
import { exposeDebugSnapshot } from "./core/DebugHooks";
import { GameConfig } from "./core/GameConfig";
import { FixedTimestepLoop } from "./core/GameLoop";
import { InputManager } from "./core/InputManager";
import { SceneManager } from "./core/SceneManager";
import { Cockpit, COCKPIT_LAYER } from "./vehicle/Cockpit";
import { RearViewMirrors } from "./vehicle/Mirrors";
import { PlayerVehicle } from "./vehicle/PlayerVehicle";
import { VehicleCamera } from "./vehicle/VehicleCamera";
import { PhoneLink } from "./net/PhoneLink";
import { PairingScreen } from "./ui/PairingScreen";
import { NEUTRAL_INPUT, stepVehicle } from "./vehicle/VehiclePhysics";
import { TestWorld } from "./world/TestWorld";

function start(): void {
  const container = document.getElementById("game");
  const fpsLabel = document.getElementById("fps");
  if (!container || !fpsLabel) {
    throw new Error("Missing #game or #fps element in index.html");
  }

  const view = new SceneManager(container);
  const world = new TestWorld(view.scene);

  // The car, its mirrors, its cockpit, and the cockpit camera at the driver's eyes.
  const vehicle = new PlayerVehicle(view.scene);
  const mirrors = new RearViewMirrors();
  mirrors.mountTo(vehicle.object);
  const cockpit = new Cockpit(mirrors.texture);
  vehicle.object.add(cockpit.group);
  const vehicleCamera = new VehicleCamera(view.camera);
  vehicleCamera.mountTo(vehicle.object);
  // The driver sees the world and the cockpit; the mirror camera sees only the world.
  view.camera.layers.enable(COCKPIT_LAYER);

  const input = new InputManager(window);

  // Phone linking screen over the paused game. The car does not move until the player starts.
  let started = false;
  const pairing = new PairingScreen(document.body, () => {
    started = true;
    // Drop focus from the start button, so Space (handbrake) cannot press it again.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  const phoneLink = new PhoneLink((state) => pairing.update(state));
  phoneLink.start();
  const cameraWorld = new THREE.Vector3();
  exposeDebugSnapshot(() => {
    view.camera.getWorldPosition(cameraWorld);
    return {
      ...vehicle.currentState,
      cameraX: cameraWorld.x,
      cameraY: cameraWorld.y,
      cameraZ: cameraWorld.z,
      lookYaw: vehicleCamera.currentLookYaw,
      mirrorFrames: mirrors.renderCount,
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

    // Before the start, keys are ignored (the linking screen is showing).
    const reset = input.consumeResetRequest();
    if (started && reset) {
      vehicle.reset();
    }
    const drive = started ? input.readVehicleInput() : NEUTRAL_INPUT;

    // Fixed-step simulation: the car advances exactly one physics step per tick.
    const steps = loop.advance(frameSeconds);
    for (let i = 0; i < steps; i += 1) {
      vehicle.setState(
        stepVehicle(vehicle.currentState, drive, GameConfig.physicsStep),
      );
    }

    // Per-frame visuals: steering wheel, gauges, look-around and sway.
    cockpit.setSteer(drive.steer);
    cockpit.setInstruments(vehicle.currentState.speed, drive.throttle);
    vehicleCamera.update(
      frameSeconds,
      vehicle.currentState,
      drive.steer,
      started && input.isLookHeld(),
      GameConfig.vehicle.maxForwardSpeed,
    );

    // Keep the endless road around the car, then draw the mirrors (every few frames)
    // into their texture, then the driver's view.
    world.update(vehicle.currentState.x, vehicle.currentState.z);
    mirrors.render(view.renderer, view.scene);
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
