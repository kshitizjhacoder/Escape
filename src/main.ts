import * as THREE from "three";
import { exposeDebugSnapshot } from "./core/DebugHooks";
import { GameConfig } from "./core/GameConfig";
import { FixedTimestepLoop } from "./core/GameLoop";
import { InputManager } from "./core/InputManager";
import { SceneManager } from "./core/SceneManager";
import { Cockpit, COCKPIT_LAYER } from "./vehicle/Cockpit";
import { CarAudio, resumeAudio } from "./vehicle/CarAudio";
import { tachFraction } from "./vehicle/CockpitMotion";
import { Headlights } from "./vehicle/Headlights";
import { Horn } from "./vehicle/Horn";
import { TurnSignal } from "./vehicle/TurnSignal";
import { CarHealth, DAMAGE_THRESHOLD } from "./physics/AccidentImpact";
import { RearViewMirrors } from "./vehicle/Mirrors";
import { PlayerVehicle } from "./vehicle/PlayerVehicle";
import { VehicleCamera } from "./vehicle/VehicleCamera";
import { mergeInputs, PhoneInput } from "./net/PhoneInput";
import { PhoneLink } from "./net/PhoneLink";
import { PairingScreen, type StartMode } from "./ui/PairingScreen";
import { NEUTRAL_INPUT, stepVehicle } from "./vehicle/VehiclePhysics";
import { CityWorld } from "./world/CityWorld";
import { resolveCollisions } from "./physics/Collision";

function start(): void {
  const container = document.getElementById("game");
  const fpsLabel = document.getElementById("fps");
  if (!container || !fpsLabel) {
    throw new Error("Missing #game or #fps element in index.html");
  }

  const view = new SceneManager(container);
  const world = new CityWorld(view.scene);

  // The car, its mirrors, its cockpit, and the cockpit camera at the driver's eyes.
  const vehicle = new PlayerVehicle(view.scene);
  const mirrors = new RearViewMirrors();
  mirrors.mountTo(vehicle.object);
  const cockpit = new Cockpit(mirrors.texture);
  vehicle.object.add(cockpit.group);
  const headlights = new Headlights(vehicle.object);
  const horn = new Horn();
  const carAudio = new CarAudio();
  const signal = new TurnSignal();
  const health = new CarHealth();
  const healthLabel = document.getElementById("health");
  const healthBar = document.getElementById("health-bar");
  const vehicleCamera = new VehicleCamera(view.camera);
  vehicleCamera.mountTo(vehicle.object);
  // The driver sees the world and the cockpit; the mirror camera sees only the world.
  view.camera.layers.enable(COCKPIT_LAYER);

  const input = new InputManager(window);

  const inputChip = document.getElementById("input-chip");

  // Phone linking screen over the paused game. The game is frozen until the player starts.
  let started = false;
  let mode: StartMode = "keyboard";
  const pairing = new PairingScreen(document.body, (chosen) => {
    started = true;
    mode = chosen;
    // The Start click is what lets the browser play sound.
    resumeAudio();
    // Drop focus from the start button, so Space (handbrake) cannot press it again.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

  // Phone controls. Keyboard and phone both drive; a silent phone counts as neutral after 1.5 s.
  const phoneInput = new PhoneInput();
  const phoneLink = new PhoneLink(
    (state) => {
      pairing.update(state);
      if (state.kind !== "connected") {
        phoneInput.clear();
        // The phone dropped mid-game: pause and show the linking screen again.
        if (started && mode === "phone") {
          started = false;
          pairing.show("Phone disconnected. The game is paused. Scan the code again, or play with the keyboard.");
        }
      }
    },
    (drive) => phoneInput.set(drive, performance.now()),
  );
  phoneLink.start();
  let lastDrive = NEUTRAL_INPUT;
  // The phone's lights button switches the headlights each time it goes down.
  let phoneLightsHeld = false;
  // The phone runs its own turn signal; the game follows it when it changes.
  let phoneIndicator = "off";
  let signalLampWasOn = false;
  // True while the car is touching something, so a continuing contact is not a new crash.
  let touching = false;
  let crashes = 0;
  let shownHealth = -1;
  let hits = 0;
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
      started,
      phoneFresh: phoneInput.isFresh(performance.now()),
      phoneTransport: phoneLink.transport(performance.now()),
      phoneDirect: phoneLink.directOpen,
      phoneDelayMs: phoneLink.delayMs,
      driveSteer: lastDrive.steer,
      driveThrottle: lastDrive.throttle,
      headlights: headlights.isOn,
      horn: horn.isOn,
      night: world.isNight,
      gear: cockpit.readout.gear,
      kmh: cockpit.readout.kmh,
      slide: vehicle.currentState.slide ?? 0,
      indicator: signal.state,
      health: health.health,
      wrecked: health.wrecked,
      crashes,
      fallen: world.fallenCount,
      cityBlocks: world.loadedBlocks,
      hits,
      drawCalls: view.renderer.info.render.calls,
      triangles: view.renderer.info.render.triangles,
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

    // While the linking screen shows, the game is frozen and keys are ignored.
    const reset = input.consumeResetRequest();
    if (started && reset) {
      // R puts the car back on the road, repaired.
      vehicle.reset();
      health.reset();
      touching = false;
    }
    const phoneFresh = phoneInput.isFresh(now);
    const wanted = started ? mergeInputs(input.readVehicleInput(), phoneInput.read(now)) : NEUTRAL_INPUT;
    // A wrecked car still steers and rolls, but the engine and brakes no longer work.
    const drive = health.wrecked ? { ...wanted, throttle: 0, brake: 0 } : wanted;
    lastDrive = drive;

    // Lights (L or the phone's LIGHTS button), night (N) and horn (H or the phone's HORN button).
    // Key presses are always read, so presses on the linking screen do nothing later.
    const buttons = phoneInput.readButtons(now);
    const lightsKey = input.consumeLightsToggle();
    const nightKey = input.consumeNightToggle();
    const phoneLightsPressed = buttons.lights && !phoneLightsHeld;
    phoneLightsHeld = buttons.lights;
    if (started && (lightsKey || phoneLightsPressed)) headlights.toggle();
    if (started && nightKey) {
      world.setNight(!world.isNight);
      // Headlights come on at dusk and go off at dawn; L still switches them by hand.
      headlights.set(world.isNight);
      cockpit.setNight(world.isNight);
    }
    horn.set(started && (input.isHornHeld() || buttons.horn));

    // Turn signals: Q / E on the keyboard, or the phone's arrows. They switch off by themselves
    // after the turn, and tick in time with the flashing lamp.
    const signalKey = input.consumeSignalPress();
    if (started && signalKey) signal.press(signalKey, now);
    if (buttons.indicator !== phoneIndicator) {
      phoneIndicator = buttons.indicator;
      if (started) signal.set(buttons.indicator, now);
    }
    signal.update(drive.steer, now);
    const signalLampOn = started && signal.lampOn(now);
    if (signalLampOn !== signalLampWasOn && signal.state !== "off") carAudio.tick(signalLampOn);
    signalLampWasOn = signalLampOn;
    if (inputChip) {
      const via = phoneLink.transport(now);
      const delay = phoneLink.delayMs;
      inputChip.textContent = phoneFresh
        ? `Phone · ${via === "webrtc" ? "WebRTC" : "WebSocket"}${delay === null ? "" : ` · ${Math.round(delay)} ms`}`
        : "Keyboard";
      inputChip.dataset.source = phoneFresh ? "phone" : "keyboard";
      inputChip.dataset.transport = phoneFresh && via ? via : "";
    }

    // Fixed-step simulation: the car advances exactly one physics step per tick.
    // Nothing advances while paused, so the car does not coast behind the linking screen.
    const steps = loop.advance(frameSeconds);
    // After each step, buildings, trees and lamps push the car back out and take its speed.
    // Crashes follow the rules in physics/AccidentImpact.ts: they cost health, make a sound,
    // and knock down trees and posts that are hit hard enough.
    for (let i = 0; i < (started ? steps : 0); i += 1) {
      const before = vehicle.currentState;
      const moved = stepVehicle(before, drive, GameConfig.physicsStep);
      const result = resolveCollisions(moved, world.collidersNear(moved.x, moved.z), touching);
      if (result.hit) hits += 1;
      if (result.hit && !touching && result.what && result.impact >= DAMAGE_THRESHOLD) {
        crashes += 1;
        carAudio.crash(result.what, Math.min(1, result.impact / 15));
      }
      health.apply(result.damage);
      if (result.knockedDown) {
        world.knockDown(result.knockedDown, Math.sin(before.heading), -Math.cos(before.heading));
      }
      touching = result.hit;
      vehicle.setState(result.state);
    }

    // Per-frame visuals: steering wheel, gauges, look-around and sway.
    cockpit.setSteer(drive.steer);
    cockpit.setIndicators({
      headlights: headlights.isOn,
      handbrake: drive.handbrake,
      horn: horn.isOn,
      signalLeft: signalLampOn && signal.state === "left",
      signalRight: signalLampOn && signal.state === "right",
      damaged: health.health < 30,
    });
    cockpit.setInstruments(vehicle.currentState.speed, drive.throttle);
    cockpit.setMapPosition(vehicle.currentState.x, vehicle.currentState.z, vehicle.currentState.heading, now);

    // Engine and tyre sounds follow the car; a wrecked engine is dead.
    const speed = vehicle.currentState.speed;
    carAudio.update({
      running: started && !health.wrecked,
      rpmFraction: tachFraction(speed, GameConfig.vehicle.maxForwardSpeed, drive.throttle),
      gear: cockpit.readout.gear,
      throttle: drive.throttle,
      slide: vehicle.currentState.slide ?? 0,
      damage: health.wear,
    });

    // Health on screen, updated only when it changes.
    const roundedHealth = Math.ceil(health.health);
    if (roundedHealth !== shownHealth) {
      shownHealth = roundedHealth;
      if (healthLabel) {
        healthLabel.textContent = health.wrecked ? "WRECKED · press R" : `Health ${roundedHealth}%`;
        healthLabel.dataset.level = roundedHealth > 60 ? "good" : roundedHealth > 30 ? "low" : "critical";
      }
      if (healthBar) healthBar.style.width = `${roundedHealth}%`;
    }
    vehicleCamera.update(
      frameSeconds,
      vehicle.currentState,
      drive.steer,
      started && input.isLookHeld(),
      GameConfig.vehicle.maxForwardSpeed,
    );

    // Keep the city around the car, then draw the mirrors (every few frames)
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
