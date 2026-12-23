import * as THREE from "three";
import { exposeDebugSnapshot } from "./core/DebugHooks";
import { GameConfig } from "./core/GameConfig";
import { FixedTimestepLoop } from "./core/GameLoop";
import { InputManager } from "./core/InputManager";
import { SceneManager } from "./core/SceneManager";
import { Cockpit, COCKPIT_LAYER } from "./vehicle/Cockpit";
import { CarAudio, resumeAudio } from "./vehicle/CarAudio";
import { FuelTank } from "./vehicle/FuelTank";
import { Gearbox } from "./vehicle/Gearbox";
import { Headlights } from "./vehicle/Headlights";
import { Ignition } from "./vehicle/Ignition";
import { Horn } from "./vehicle/Horn";
import { TurnSignal } from "./vehicle/TurnSignal";
import { CarHealth, DAMAGE_THRESHOLD } from "./physics/AccidentImpact";
import { RearViewMirrors } from "./vehicle/Mirrors";
import { PlayerVehicle } from "./vehicle/PlayerVehicle";
import { VehicleCamera } from "./vehicle/VehicleCamera";
import { ChaseCamera } from "./vehicle/ChaseCamera";
import { CarModel } from "./vehicle/CarModel";
import { verticalFovFor } from "./core/CameraFov";
import { mergeInputs, PhoneInput } from "./net/PhoneInput";
import { PhoneLink } from "./net/PhoneLink";
import { PairingScreen, type StartMode } from "./ui/PairingScreen";
import { NEUTRAL_INPUT, REST_STATE, stepVehicle } from "./vehicle/VehiclePhysics";
import { CityWorld } from "./world/CityWorld";
import { type Ground } from "./world/Ground";
import { Suspension } from "./vehicle/Suspension";
import { TyreSound } from "./audio/TyreSound";
import { resolveCollisions } from "./physics/Collision";
import { velocityOf } from "./physics/CarCollision";
import { PoliceCarModel } from "./police/PoliceCarModel";
import { PoliceSquad } from "./police/PoliceSquad";
import { PoliceSirens } from "./police/Siren";
import { CHASE, ChaseLevels, policeFor } from "./game/ChaseLevels";
import { ChaseHud } from "./ui/ChaseHud";
import { MiniMap } from "./ui/MiniMap";
import { Traffic, TRAFFIC } from "./traffic/Traffic";
import { TrafficFleet } from "./traffic/TrafficModels";
import { distanceToBorder } from "./world/CityLimits";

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
  // The car seen from outside (third-person view). It casts a real sun shadow; its soft
  // contact-shadow decal must not.
  const carModel = new CarModel();
  vehicle.object.add(carModel.group);
  view.castShadows(carModel.group);
  const contactShadow = carModel.group.getObjectByName("car-shadow");
  if (contactShadow) contactShadow.castShadow = false;
  const horn = new Horn();
  const carAudio = new CarAudio();
  const signal = new TurnSignal();
  const health = new CarHealth();
  const healthLabel = document.getElementById("health");
  const healthBar = document.getElementById("health-bar");
  // The engine starts off: I (or the phone's ENGINE button) turns it on, and the first throttle
  // press also starts it (see Ignition). Fuel burns while it runs; an empty tank stalls it.
  const ignition = new Ignition();
  const fuel = new FuelTank();
  // Automatic by default (the old behaviour). X / Z, or the phone in tilt mode, switch to the
  // manual gearbox; R goes back to automatic.
  const gearbox = new Gearbox();
  const fuelLabel = document.getElementById("fuel");
  const fuelBar = document.getElementById("fuel-bar");
  const engineNotice = document.getElementById("engine-notice");
  const tyreSound = new TyreSound();
  // Four-corner springs: the car rides up kerbs (front first, then rear) and tilts with one side up.
  const suspension = new Suspension();
  const heightAt = (x: number, z: number): number => world.heightAt(x, z);
  suspension.reset(vehicle.currentState, heightAt);
  let ground: Ground = world.groundAt(vehicle.currentState.x, vehicle.currentState.z);
  const vehicleCamera = new VehicleCamera(view.camera);
  vehicleCamera.mountTo(vehicle.object);
  // The driver sees the world and the cockpit; the mirror camera sees only the world.
  view.camera.layers.enable(COCKPIT_LAYER);
  const chaseCamera = new ChaseCamera(view.camera);

  // View: third person behind the car (default) or the cockpit. V switches; ?view=cockpit starts
  // in the cockpit. Third person hides the cockpit and skips the mirror pass; the cockpit view
  // hides the exterior body (the headlights still work, they are lights on the car object).
  let viewMode: "chase" | "cockpit" =
    new URLSearchParams(window.location.search).get("view") === "cockpit" ? "cockpit" : "chase";
  const applyView = (): void => {
    const chase = viewMode === "chase";
    cockpit.group.visible = !chase;
    carModel.visible = chase;
    if (chase) {
      view.scene.add(view.camera);
      chaseCamera.snap();
    } else {
      vehicleCamera.mountTo(vehicle.object);
      view.camera.fov = verticalFovFor(view.camera.aspect);
      view.camera.updateProjectionMatrix();
    }
  };
  applyView();

  // Police that chase and ram the player (see police/PoliceSquad): two on level 1, one more each
  // level (see game/ChaseLevels). Browser tests of other
  // features switch them off through localStorage, so nothing rams the car while they measure it.
  const policeOn = !(import.meta.env.DEV && window.localStorage.getItem("escape.police") === "off");
  const squad = new PoliceSquad(world);
  const levels = new ChaseLevels();
  const chaseHud = new ChaseHud(document.body);
  const miniMap = new MiniMap(document.body, GameConfig.world.citySeed);
  // Built as the levels need them, then reused.
  const policeModels: PoliceCarModel[] = [];
  const sirens = new PoliceSirens();
  // The two nearest cars' sirens sound. A car keeps its siren slot while it stays among them.
  const sirenSlots: [number, number] = [-1, -1];
  let rams = 0;
  // Civilian cars driving around the player (see traffic/Traffic), switched off in most tests.
  const trafficOn = !(import.meta.env.DEV && window.localStorage.getItem("escape.traffic") === "off");
  const traffic = trafficOn ? new Traffic(world, GameConfig.world.citySeed) : null;
  const trafficFleet = trafficOn ? new TrafficFleet(view.scene, TRAFFIC.count) : null;
  traffic?.reset(vehicle.currentState);
  let trafficHits = 0;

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
  // Small notice over the running game while the phone reconnects (it does not pause the game).
  const phoneNotice = document.getElementById("phone-notice");
  // Dev/tests only: `?phoneGraceMs=2000` asks the dev server for a short reconnect grace period.
  const graceParam = Number(new URLSearchParams(window.location.search).get("phoneGraceMs"));
  const phoneGraceMs = import.meta.env.DEV && Number.isFinite(graceParam) && graceParam > 0 ? graceParam : null;
  const phoneLink = new PhoneLink(
    (state) => {
      pairing.update(state);
      if (phoneNotice) phoneNotice.hidden = !(started && state.kind === "reconnecting");
      if (state.kind === "reconnecting") {
        // The phone's connection dropped but the server keeps its place for a while: the car
        // goes neutral at once and the game keeps running; the phone reconnects by itself.
        phoneInput.clear();
      } else if (state.kind !== "connected") {
        phoneInput.clear();
        // The phone is gone for good (it did not come back in time): pause and show the
        // linking screen again.
        if (started && mode === "phone") {
          started = false;
          pairing.show("Phone disconnected. The game is paused. Scan the code again, or play with the keyboard.");
        }
      }
    },
    (drive) => phoneInput.set(drive, performance.now()),
    window.location,
    undefined,
    phoneGraceMs,
  );
  phoneLink.start();
  let lastDrive = NEUTRAL_INPUT;
  // The phone's lights button switches the headlights each time it goes down.
  let phoneLightsHeld = false;
  // The phone's engine button switches the ignition each time it goes down.
  let phoneEngineHeld = false;
  // The phone's UP / DOWN shift each time they go down; its tilt mode asks for the manual gearbox.
  let phoneShiftUpHeld = false;
  let phoneShiftDownHeld = false;
  let phoneManual = false;
  // The phone runs its own turn signal; the game follows it when it changes.
  let phoneIndicator = "off";
  let signalLampWasOn = false;
  // True while the car is touching something, so a continuing contact is not a new crash.
  let touching = false;
  let crashes = 0;
  let shownHealth = -1;
  let shownFuel = -1;
  let shownFuelLow: boolean | null = null;
  let shownEngineOff: boolean | null = null;
  let hits = 0;
  const cameraWorld = new THREE.Vector3();
  // Dev/tests only: put the car somewhere, or set the fuel, without driving for minutes.
  const debugActions = {
    placeCar: (x: number, z: number, heading = 0): void => {
      vehicle.setState({ ...REST_STATE, x, z, heading });
      suspension.reset(vehicle.currentState, heightAt);
      touching = false;
      chaseCamera.snap();
    },
    setFuel: (fraction: number): void => fuel.set(fraction),
    setHealth: (value: number): void => {
      health.reset();
      health.apply(100 - value);
    },
    setLevel: (level: number): void => {
      levels.startAt(level);
      squad.reset(policeFor(level));
    },
  };
  exposeDebugSnapshot(() => {
    view.camera.getWorldPosition(cameraWorld);
    return {
      ...vehicle.currentState,
      cameraX: cameraWorld.x,
      cameraY: cameraWorld.y,
      cameraZ: cameraWorld.z,
      lookYaw: viewMode === "cockpit" ? vehicleCamera.currentLookYaw : chaseCamera.currentOrbit,
      view: viewMode,
      carModelVisible: carModel.visible && carModel.group.parent === vehicle.object,
      mirrorFrames: mirrors.renderCount,
      started,
      phoneFresh: phoneInput.isFresh(performance.now()),
      phoneTransport: phoneLink.transport(performance.now()),
      phoneDirect: phoneLink.directOpen,
      phoneDelayMs: phoneLink.delayMs,
      phoneLink: phoneLink.current.kind,
      driveSteer: lastDrive.steer,
      driveThrottle: lastDrive.throttle,
      headlights: headlights.isOn,
      horn: horn.isOn,
      night: world.isNight,
      gear: cockpit.readout.gear,
      gearbox: gearbox.mode,
      rpm: Math.round(
        gearbox.reading(vehicle.currentState.speed, lastDrive.throttle).rpmFraction * GameConfig.gearbox.tachMaxRpm,
      ),
      shiftDenied: gearbox.denied,
      kmh: cockpit.readout.kmh,
      slide: vehicle.currentState.slide ?? 0,
      indicator: signal.state,
      ignition: ignition.state,
      fuel: fuel.fraction,
      ground,
      health: health.health,
      wrecked: health.wrecked,
      crashes,
      fallen: world.fallenCount,
      cityBlocks: world.loadedBlocks,
      hits,
      police: squad.units.map((u) => ({
        x: u.state.x,
        z: u.state.z,
        speed: u.state.speed,
        role: u.role,
        mode: u.mode,
        health: u.health,
      })),
      rams,
      sirens: sirens.audible,
      level: levels.level,
      chasePhase: levels.phase,
      cooldownLeft: levels.cooldownLeft,
      policeCount: squad.count,
      searching: squad.searching,
      minimapPolice: miniMap.policeShown,
      traffic: (traffic?.cars ?? []).map((c) => ({ x: c.x, z: c.z, speed: c.speed, design: c.design, crashed: c.crashed })),
      trafficHits,
      borderDistance: distanceToBorder(vehicle.currentState.x, vehicle.currentState.z),
      drawCalls: view.renderer.info.render.calls,
      triangles: view.renderer.info.render.triangles,
    };
  }, debugActions);

  /** The nearest working police car: metres away, and its direction clockwise from straight ahead. */
  const nearestPolice = (): { distance: number; bearing: number } | null => {
    const me = vehicle.currentState;
    let best: { distance: number; bearing: number } | null = null;
    for (const unit of squad.units) {
      if (unit.wrecked) continue;
      const dx = unit.state.x - me.x;
      const dz = unit.state.z - me.z;
      const distance = Math.hypot(dx, dz);
      if (!best || distance < best.distance) best = { distance, bearing: Math.atan2(dx, -dz) - me.heading };
    }
    return best;
  };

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
      // R puts the car back on the road, repaired, refuelled, with the engine running.
      vehicle.reset();
      suspension.reset(vehicle.currentState, heightAt);
      health.reset();
      fuel.refill();
      ignition.reset(now);
      gearbox.reset();
      traffic?.reset(vehicle.currentState);
      // The same level again, with the same number of police.
      levels.retry();
      squad.reset(policeFor(levels.level));
      touching = false;
    }
    const phoneFresh = phoneInput.isFresh(now);
    const wanted = started ? mergeInputs(input.readVehicleInput(), phoneInput.read(now)) : NEUTRAL_INPUT;
    const buttons = phoneInput.readButtons(now);

    // Ignition: I or the phone's ENGINE button (on its down edge) turns the key. The first throttle
    // press with the engine off starts it too, so "Start, then hold W" still drives. A wrecked
    // engine is dead until R; an empty tank stalls it.
    const ignitionKey = input.consumeIgnitionToggle();
    const phoneEnginePressed = buttons.engine && !phoneEngineHeld;
    phoneEngineHeld = buttons.engine;
    if (started && !health.wrecked) {
      if (ignitionKey || phoneEnginePressed) ignition.toggle(now);
      if (wanted.throttle > 0) ignition.throttlePressed(now);
    }
    if (health.wrecked) ignition.stall();
    ignition.update(now, fuel.empty);

    // A wrecked car still steers and rolls, but the engine and brakes no longer work.
    // With the engine off (or still cranking) the throttle does nothing; brakes and steering work.
    const powered = ignition.running ? wanted : { ...wanted, throttle: 0 };
    const drive = health.wrecked ? { ...powered, throttle: 0, brake: 0 } : powered;
    lastDrive = drive;

    // Gears. In automatic, X / Z (or the phone's UP / DOWN) first switch to manual in the gear
    // that fits the speed; after that each press shifts once. The phone in tilt mode keeps the
    // gearbox manual while it stays in tilt mode, and switching it back to the wheel returns to
    // automatic.
    const shiftUpKey = input.consumeShiftUp();
    const shiftDownKey = input.consumeShiftDown();
    const phoneShiftUp = buttons.shiftUp && !phoneShiftUpHeld;
    const phoneShiftDown = buttons.shiftDown && !phoneShiftDownHeld;
    phoneShiftUpHeld = buttons.shiftUp;
    phoneShiftDownHeld = buttons.shiftDown;
    if (started) {
      const v = vehicle.currentState.speed;
      if (buttons.manual) gearbox.setMode("manual", v);
      else if (phoneManual) gearbox.setMode("auto", v);
      if (shiftUpKey || phoneShiftUp) {
        if (gearbox.mode === "manual") gearbox.shiftUp(v);
        else gearbox.setMode("manual", v);
      }
      if (shiftDownKey || phoneShiftDown) {
        if (gearbox.mode === "manual") gearbox.shiftDown(v);
        else gearbox.setMode("manual", v);
      }
    }
    phoneManual = buttons.manual;

    // Lights (L or the phone's LIGHTS button), night (N) and horn (H or the phone's HORN button).
    // Key presses are always read, so presses on the linking screen do nothing later.
    const viewKey = input.consumeViewToggle();
    if (started && viewKey) {
      viewMode = viewMode === "chase" ? "cockpit" : "chase";
      applyView();
    }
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
      // Manual gearbox: the engine's push and engine braking for this step (automatic: none,
      // and the physics drives the car exactly as before).
      const power = gearbox.power(before.speed, drive.throttle, ignition.running);
      const moved = stepVehicle(before, drive, GameConfig.physicsStep, ground, power);
      const result = resolveCollisions(moved, world.collidersNear(moved.x, moved.z), touching);
      if (result.hit) hits += 1;
      if (result.hit && !touching && result.what && result.impact >= DAMAGE_THRESHOLD) {
        crashes += 1;
        // Two-part crash: the car's bodywork first, then the thing it hit (and its fall, if knocked down).
        carAudio.crash(result.what, Math.min(1, result.impact / 15), {
          part: result.part ?? undefined,
          knockedDown: Boolean(result.knockedDown),
        });
      }
      health.apply(result.damage);
      if (result.knockedDown) {
        // It falls away from the part of the car that hit it (a swinging tail throws it backwards).
        const dx = result.point ? result.point.x - result.state.x : Math.sin(before.heading);
        const dz = result.point ? result.point.z - result.state.z : -Math.cos(before.heading);
        const len = Math.hypot(dx, dz) || 1;
        world.knockDown(result.knockedDown, dx / len, dz / len);
      }
      touching = result.hit;
      // Suspension: kerbs lift the car, a kerb hit at speed scrubs a little speed, and each axle
      // crossing a step thumps (sound and a small camera judder).
      const ride = suspension.step(result.state, GameConfig.physicsStep, heightAt);
      const s = result.state.speed;
      const after = ride.speedLoss > 0
        ? { ...result.state, speed: Math.sign(s) * Math.max(0, Math.abs(s) - ride.speedLoss) }
        : result.state;
      // The police drive, then any ram shoves the player's car.
      const chase = policeOn ? squad.step(GameConfig.physicsStep, after, health.wrecked || levels.phase === "busted", traffic?.cars) : null;
      let shoved = chase ? chase.player : after;
      for (const event of chase?.events ?? []) {
        if (event.kind === "ram") {
          rams += 1;
          health.apply(event.playerDamage);
          carAudio.crash("car", Math.min(1, event.impact / 12), { part: event.part });
        } else {
          // A police car hitting something: quieter the further away it is.
          const away = Math.hypot(event.x - after.x, event.z - after.z);
          const strength = Math.min(1, event.impact / 15) * Math.max(0, 1 - away / 60);
          if (strength > 0.08) carAudio.crash(event.what, strength, { part: event.part });
        }
      }
      // The civilian cars drive; hits shove them, the player and the police.
      if (traffic) {
        const flow = traffic.step(GameConfig.physicsStep, shoved, squad.units.map((unit) => unit.state));
        shoved = flow.player;
        const damages = new Map<number, number>();
        for (const event of flow.events) {
          if (event.kind === "player") {
            trafficHits += 1;
            health.apply(event.damage);
            carAudio.crash("car", Math.min(1, event.impact / 12), { part: event.part });
            continue;
          }
          if (event.kind === "police") damages.set(event.unit, (damages.get(event.unit) ?? 0) + event.damage);
          const away = Math.hypot(event.x - after.x, event.z - after.z);
          const strength = Math.min(1, event.impact / 15) * Math.max(0, 1 - away / 60);
          if (strength > 0.08) carAudio.crash("car", strength, { part: event.part });
        }
        flow.police.forEach((state, index) => {
          if (state !== squad.units[index]?.state) squad.knock(index, state, damages.get(index) ?? 0);
        });
      }
      if (policeOn) {
        const change = levels.step(GameConfig.physicsStep, {
          active: squad.active,
          searching: squad.searching,
          wrecked: health.wrecked,
          fuelEmpty: fuel.empty,
        });
        if (change === "escaped") {
          // Next level: one more police car after a breather, with a repaired car and a full tank.
          squad.reset(policeFor(levels.level), CHASE.breather);
          health.reset();
          fuel.refill();
        }
      }
      vehicle.setState(shoved);
      vehicle.setPose(ride);
      if (ride.jolt > 0) {
        tyreSound.curbBump(ride.jolt);
        vehicleCamera.bump(ride.jolt);
      }
      // What the tyres are on (asphalt, paving, grass), for grip and tyre sound.
      ground = world.groundAt(after.x, after.z);
      gearbox.update(GameConfig.physicsStep, after.speed, drive.throttle, ignition.running);
      // Fuel burns with throttle and revs while the engine runs, and faster in a chase: escape
      // before the tank is empty.
      fuel.burn(
        GameConfig.physicsStep * levels.fuelFactor,
        gearbox.reading(after.speed, drive.throttle).rpmFraction,
        drive.throttle,
        ignition.running,
      );
    }
    // Running dry stalls the engine at once (not only at the next frame's update).
    if (fuel.empty) ignition.update(now, true);

    // Per-frame visuals: steering wheel, gauges, look-around and sway.
    cockpit.setSteer(drive.steer);
    cockpit.setIndicators({
      headlights: headlights.isOn,
      handbrake: drive.handbrake,
      horn: horn.isOn,
      signalLeft: signalLampOn && signal.state === "left",
      signalRight: signalLampOn && signal.state === "right",
      damaged: health.health < 30,
      lowFuel: fuel.low,
      engineOff: started && !ignition.running,
    });
    cockpit.setFuel(fuel.fraction);
    cockpit.setEngine(ignition.state);
    // Gear and revs: from the gearbox in manual, from the speed in automatic.
    const gearReading = gearbox.reading(vehicle.currentState.speed, drive.throttle);
    cockpit.setInstruments(
      vehicle.currentState.speed,
      drive.throttle,
      gearbox.mode === "manual"
        ? { gear: gearReading.gear, rpmFraction: gearReading.rpmFraction, denied: gearbox.denied }
        : undefined,
    );
    const mapPolice = squad.units.map((unit) => ({
      x: unit.state.x,
      z: unit.state.z,
      heading: unit.state.heading,
      wrecked: unit.wrecked,
      searching: squad.searching,
    }));
    const at = vehicle.currentState;
    cockpit.setMapPosition(at.x, at.z, at.heading, now, mapPolice, traffic?.cars);
    // Third person has no dashboard, so its map, gear and speed are on the screen.
    miniMap.visible = started && viewMode === "chase";
    miniMap.update(now, {
      x: at.x,
      z: at.z,
      heading: at.heading,
      gear: cockpit.readout.gear,
      manual: gearbox.mode === "manual",
      kmh: cockpit.readout.kmh,
      police: mapPolice,
      traffic: traffic?.cars ?? [],
    });

    // Engine and tyre sounds follow the car; the engine sounds only while it runs (never when
    // wrecked: the ignition is stalled then).
    const speed = vehicle.currentState.speed;
    carAudio.update({
      // `running` = the game is live; the ignition drives cranking, running and the run-down.
      running: started,
      ignition: ignition.state,
      rpmFraction: gearReading.rpmFraction,
      gear: gearReading.gear,
      throttle: drive.throttle,
      // No tarmac screech on grass: TyreSound makes the grass slide sound there.
      slide: ground === "grass" ? 0 : (vehicle.currentState.slide ?? 0),
      damage: health.wear,
    });
    tyreSound.update({
      speed,
      ground,
      slide: vehicle.currentState.slide ?? 0,
      running: started,
    });

    if (traffic && trafficFleet) trafficFleet.update(started ? frameSeconds : 0, now, traffic.cars, world.isNight);

    // Police: cars, sirens, and the distance and direction of the nearest one.
    {
      const me = vehicle.currentState;
      const units = squad.units;
      // Built one per frame before the chase needs them, so its start does not stutter.
      if (policeOn && policeModels.length < squad.count) {
        policeModels.push(new PoliceCarModel(view.scene, policeModels.length));
      }
      policeModels.forEach((model, i) => {
        const unit = units[i];
        model.visible = unit !== undefined;
        if (unit) model.update(started ? frameSeconds : 0, now, unit, world.isNight);
      });
      const loudest = units
        .map((unit, i) => ({ i, away: unit.wrecked ? Infinity : Math.hypot(unit.state.x - me.x, unit.state.z - me.z) }))
        .sort((a, b) => a.away - b.away)
        .slice(0, sirenSlots.length)
        .map((u) => u.i);
      const waiting = loudest.filter((i) => !sirenSlots.includes(i));
      sirenSlots.forEach((i, slot) => {
        if (!loudest.includes(i)) sirenSlots[slot] = waiting.shift() ?? -1;
      });
      const myVelocity = velocityOf(me);
      sirens.update(
        { x: me.x, z: me.z, heading: me.heading, vx: myVelocity.x, vz: myVelocity.z },
        sirenSlots.map((i) => {
          const unit = units[i];
          if (!unit) return { x: me.x, z: me.z, vx: 0, vz: 0, on: false };
          const v = velocityOf(unit.state);
          return { x: unit.state.x, z: unit.state.z, vx: v.x, vz: v.z, on: !unit.wrecked };
        }),
        started,
      );
      chaseHud.update(started && policeOn, {
        phase: levels.phase,
        level: levels.level,
        police: squad.count,
        cooldownLeft: levels.cooldownLeft,
        cooldownFraction: levels.cooldownFraction,
        bustedBy: levels.bustedBy,
        nearest: nearestPolice(),
      });
    }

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
    // Fuel on screen (whole percent), amber when low; and the engine-off notice after Start.
    const fuelPercent = Math.ceil(fuel.fraction * 100);
    if (fuelPercent !== shownFuel || fuel.low !== shownFuelLow) {
      shownFuel = fuelPercent;
      shownFuelLow = fuel.low;
      if (fuelLabel) {
        fuelLabel.textContent = fuel.empty ? "Fuel empty · press R" : `Fuel ${fuelPercent}%`;
        fuelLabel.dataset.level = fuel.low ? "low" : "good";
      }
      if (fuelBar) fuelBar.style.width = `${fuelPercent}%`;
    }
    // (The "BUSTED" banner already says why the engine is off after a chase.)
    const engineOff = started && !health.wrecked && levels.phase !== "busted" && ignition.state === "off";
    if (engineOff !== shownEngineOff) {
      shownEngineOff = engineOff;
      if (engineNotice) {
        engineNotice.hidden = !engineOff;
        engineNotice.textContent = fuel.empty ? "OUT OF FUEL · press R" : "ENGINE OFF · press I";
      }
    }

    // The exterior: wheels spin and steer, round headlamps glow, brake, reverse and indicator lamps.
    {
      const v = vehicle.currentState.speed;
      carModel.update(frameSeconds, {
        speed: v,
        steer: drive.steer,
        braking: started && drive.brake > 0 && v > 0.2,
        reversing: v < -0.1,
        headlights: headlights.isOn,
        signalLeft: signalLampOn && signal.state === "left",
        signalRight: signalLampOn && signal.state === "right",
      });
    }

    if (viewMode === "cockpit") {
      vehicleCamera.update(
        frameSeconds,
        vehicle.currentState,
        drive.steer,
        started && input.isLookHeld(),
        GameConfig.vehicle.maxForwardSpeed,
      );
    } else {
      const s = vehicle.currentState;
      chaseCamera.update(
        frameSeconds,
        s,
        drive.steer,
        started && input.isLookHeld(),
        vehicle.currentPose.height,
        world.collidersNear(s.x, s.z),
      );
    }

    // Keep the city around the car, then draw the mirrors (every few frames)
    // into their texture, then the driver's view.
    world.update(vehicle.currentState.x, vehicle.currentState.z);
    // The mirrors are only seen from the cockpit.
    if (viewMode === "cockpit") mirrors.render(view.renderer, view.scene);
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
