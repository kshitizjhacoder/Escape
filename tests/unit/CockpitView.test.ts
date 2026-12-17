import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { verticalFovFor } from "../../src/core/CameraFov";
import { GameConfig } from "../../src/core/GameConfig";
import { needleAngle } from "../../src/vehicle/CockpitMotion";
import { Cockpit, COCKPIT_LAYER, CockpitPart } from "../../src/vehicle/Cockpit";
import { RearViewMirrors } from "../../src/vehicle/Mirrors";

/**
 * Checks what the driver can see from the right seat (right-hand drive).
 * Rays are cast from the driver's eyes. Angles are measured from straight ahead (-Z):
 * `down` is degrees below the horizon, `side` is degrees to the right.
 */

const DEG = Math.PI / 180;
const c = GameConfig.cockpit;
const EYE = new THREE.Vector3(c.eyeSide, c.eyeHeight, c.eyeForward);

interface Built {
  car: THREE.Group;
  cockpit: Cockpit;
}

function buildCockpit(steer = 0): Built {
  const car = new THREE.Group();
  const cockpit = new Cockpit();
  cockpit.setSteer(steer);
  car.add(cockpit.group);
  car.updateMatrixWorld(true);
  return { car, cockpit };
}

/** A raycaster that sees the cockpit layer (raycasters see only layer 0 by default). */
function cockpitRay(origin: THREE.Vector3, direction: THREE.Vector3): THREE.Raycaster {
  const ray = new THREE.Raycaster(origin, direction.clone().normalize(), 0, 50);
  ray.layers.enable(COCKPIT_LAYER);
  return ray;
}

function directionFor(downDeg: number, sideDeg: number): THREE.Vector3 {
  const down = downDeg * DEG;
  const side = sideDeg * DEG;
  return new THREE.Vector3(
    Math.sin(side) * Math.cos(down),
    -Math.sin(down),
    -Math.cos(side) * Math.cos(down),
  );
}

function firstHit(car: THREE.Group, downDeg: number, sideDeg: number): THREE.Intersection | undefined {
  return cockpitRay(EYE, directionFor(downDeg, sideDeg)).intersectObject(car, true)[0];
}

function part(cockpit: Cockpit, name: string): THREE.Object3D {
  const found = cockpit.group.getObjectByName(name);
  if (!found) throw new Error(`cockpit part "${name}" is missing`);
  return found;
}

function worldPosition(object: THREE.Object3D): THREE.Vector3 {
  return object.getWorldPosition(new THREE.Vector3());
}

/** The driver's camera at the eyes, as the game sets it up (16:9 window). */
function driverCamera(lookYaw = 0): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(verticalFovFor(16 / 9), 16 / 9, 0.1, 100);
  camera.rotation.order = "YXZ";
  camera.position.copy(EYE);
  camera.rotation.set(c.basePitch, -lookYaw, 0);
  camera.updateMatrixWorld(true);
  return camera;
}

/** True when the point is inside the camera's picture (in front of it and within the frame). */
function onScreen(camera: THREE.PerspectiveCamera, point: THREE.Vector3): boolean {
  const inCamera = point.clone().applyMatrix4(camera.matrixWorldInverse);
  if (inCamera.z >= 0) return false;
  const ndc = point.clone().project(camera);
  return Math.abs(ndc.x) < 1 && Math.abs(ndc.y) < 1;
}

/** True when nothing in the cockpit is between the driver's eyes and the object's centre. */
function unobstructed(car: THREE.Group, object: THREE.Object3D): boolean {
  const target = worldPosition(object);
  const hit = cockpitRay(EYE, target.clone().sub(EYE)).intersectObject(car, true)[0];
  return hit?.object === object;
}

describe("cockpit view (right-hand drive)", () => {
  const sides = [-30, -20, -10, 0, 10, 20, 30];
  const downs = [-10, -5, 0, 2, 4, 6, 8];

  it("seats the driver on the right of the car", () => {
    expect(c.eyeSide).toBeGreaterThan(0.2);
    expect(c.eyeSide).toBeLessThan(0.6);
  });

  it("keeps the road ahead clear from 10 degrees above the horizon to 8 degrees below, across ±30 degrees", () => {
    const { car } = buildCockpit();
    const blocked: string[] = [];
    for (const side of sides) {
      for (const down of downs) {
        const hit = firstHit(car, down, side);
        if (hit) blocked.push(`side ${side}°, down ${down}° hits ${hit.object.name || "a part"}`);
      }
    }
    expect(blocked).toEqual([]);
  });

  it("keeps the view clear with the steering wheel at full lock", () => {
    for (const steer of [-1, 1]) {
      const { car } = buildCockpit(steer);
      for (const side of sides) {
        for (const down of downs) {
          expect(firstHit(car, down, side)).toBeUndefined();
        }
      }
    }
  });

  it("puts the steering wheel straight in front of the driver, on the right", () => {
    const { cockpit } = buildCockpit();
    const wheel = worldPosition(part(cockpit, CockpitPart.steeringWheel));
    expect(wheel.x).toBeCloseTo(c.eyeSide, 5);
    expect(wheel.x).toBeGreaterThan(0);
    expect(wheel.z).toBeLessThan(c.eyeForward);
    expect(wheel.y).toBeLessThan(c.eyeHeight);
  });

  it("shows the upper half of the wheel, hub included, in the default view", () => {
    const { car, cockpit } = buildCockpit();
    const camera = driverCamera();
    const rimTop = part(cockpit, CockpitPart.steeringWheel).localToWorld(new THREE.Vector3(0, 0.18, 0));
    expect(onScreen(camera, rimTop)).toBe(true);
    expect(onScreen(camera, worldPosition(part(cockpit, CockpitPart.wheelHub)))).toBe(true);
    // Looking down past the rim lands on the wheel, gauges or dashboard, not the road.
    expect(firstHit(car, 30, 0)).toBeDefined();
  });

  it("shows the gauges through the wheel's upper opening, unblocked", () => {
    const { car, cockpit } = buildCockpit();
    const camera = driverCamera();
    for (const name of [CockpitPart.speedNeedle, CockpitPart.tachNeedle]) {
      const needle = part(cockpit, name);
      expect(onScreen(camera, worldPosition(needle))).toBe(true);
      // Nothing but the gauge's own parts lies between the eyes and the needle pivot.
      const target = worldPosition(needle);
      const hit = cockpitRay(EYE, target.clone().sub(EYE)).intersectObject(car, true)[0];
      expect(hit).toBeDefined();
      expect(hit!.distance).toBeGreaterThan(EYE.distanceTo(target) - 0.02);
    }
  });

  it("puts the dashboard just below the clear band, close in front of the driver", () => {
    const { car } = buildCockpit();
    for (const side of [-30, -20, 20]) {
      const hit = firstHit(car, 14, side);
      expect(hit, `side ${side}°`).toBeDefined();
      expect(hit!.distance).toBeLessThan(1.2);
    }
  });

  it("has the parts of the reference cabin: hooded cluster, gear display, centre stack, gear lever and sun visors", () => {
    const { cockpit } = buildCockpit();
    for (const name of [
      CockpitPart.dashboardTop,
      CockpitPart.clusterHood,
      CockpitPart.gearDisplay,
      CockpitPart.centreStack,
      CockpitPart.gearLever,
      CockpitPart.sunVisorLeft,
      CockpitPart.sunVisorRight,
    ]) {
      part(cockpit, name);
    }
  });

  it("shows the gear display through the wheel, and the gear lever and driver's visor in the default view", () => {
    const { car, cockpit } = buildCockpit();
    const camera = driverCamera();
    const display = part(cockpit, CockpitPart.gearDisplay);
    expect(onScreen(camera, worldPosition(display))).toBe(true);
    expect(unobstructed(car, display)).toBe(true);
    const lever = part(cockpit, CockpitPart.gearLever).localToWorld(new THREE.Vector3(0.012, 0.235, 0));
    expect(onScreen(camera, lever)).toBe(true);
    // The driver's visor is in view; the passenger's is off to the left, as in a real car.
    expect(onScreen(camera, worldPosition(part(cockpit, CockpitPart.sunVisorRight)))).toBe(true);
  });

  it("uses a resting camera tilt that looks only slightly down", () => {
    expect(c.basePitch).toBeLessThanOrEqual(0);
    expect(c.basePitch).toBeGreaterThan(-0.15);
  });
});

describe("mirrors", () => {
  it("has a left door mirror, a right door mirror and a rear-view mirror in the right places", () => {
    const { cockpit } = buildCockpit();
    const left = worldPosition(part(cockpit, CockpitPart.mirrorLeft));
    const right = worldPosition(part(cockpit, CockpitPart.mirrorRight));
    const rear = worldPosition(part(cockpit, CockpitPart.mirrorRear));

    // Door mirrors sit outside the doors (doors are at about ±0.87 m).
    expect(left.x).toBeLessThan(-0.9);
    expect(right.x).toBeGreaterThan(0.9);
    // Rear-view mirror: top centre of the windscreen, above eye level, ahead of the driver.
    expect(Math.abs(rear.x)).toBeLessThan(0.2);
    expect(rear.y).toBeGreaterThan(c.eyeHeight);
    expect(rear.z).toBeLessThan(c.eyeForward);
  });

  it("turns every mirror glass towards the driver's eyes", () => {
    const { cockpit } = buildCockpit();
    for (const name of [CockpitPart.mirrorLeft, CockpitPart.mirrorRight, CockpitPart.mirrorRear]) {
      const glass = part(cockpit, name);
      const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(glass.getWorldQuaternion(new THREE.Quaternion()));
      const toEye = EYE.clone().sub(worldPosition(glass)).normalize();
      expect(normal.dot(toEye), name).toBeGreaterThan(0.5);
    }
  });

  it("shows the driver's (right) mirror and the rear-view mirror in the default view, unblocked", () => {
    const { car, cockpit } = buildCockpit();
    const camera = driverCamera();
    for (const name of [CockpitPart.mirrorRight, CockpitPart.mirrorRear]) {
      const glass = part(cockpit, name);
      expect(onScreen(camera, worldPosition(glass)), `${name} on screen`).toBe(true);
      expect(unobstructed(car, glass), `${name} unblocked`).toBe(true);
    }
  });

  it("fits the whole rear-view mirror glass on a 16:9 screen", () => {
    const { cockpit } = buildCockpit();
    const glass = part(cockpit, CockpitPart.mirrorRear);
    const camera = driverCamera();
    for (const fx of [-0.5, 0.5]) {
      for (const fy of [-0.5, 0.5]) {
        expect(onScreen(camera, glass.localToWorld(new THREE.Vector3(fx * 0.27, fy * 0.075, 0)))).toBe(true);
      }
    }
  });

  it("keeps most of each mirror glass uncovered from the driver's seat, not just its centre", () => {
    const { car, cockpit } = buildCockpit();
    const sizes: Record<string, [number, number]> = {
      [CockpitPart.mirrorLeft]: [0.2, 0.13],
      [CockpitPart.mirrorRight]: [0.2, 0.13],
      [CockpitPart.mirrorRear]: [0.27, 0.075],
    };
    for (const [name, [width, height]] of Object.entries(sizes)) {
      const glass = part(cockpit, name);
      const blocked: string[] = [];
      // A 3 × 3 grid over the middle 60% of the glass.
      for (const fx of [-0.3, 0, 0.3]) {
        for (const fy of [-0.3, 0, 0.3]) {
          const point = glass.localToWorld(new THREE.Vector3(fx * width, fy * height, 0));
          const hit = cockpitRay(EYE, point.clone().sub(EYE)).intersectObject(car, true)[0];
          if (hit?.object !== glass) blocked.push(`${fx},${fy} by ${hit?.object.name || "a part"}`);
        }
      }
      expect(blocked, name).toEqual([]);
    }
  });

  it("shows the passenger's (left) mirror when the driver looks left (C + steer left), as in a real car", () => {
    const { car, cockpit } = buildCockpit();
    const glass = part(cockpit, CockpitPart.mirrorLeft);
    expect(onScreen(driverCamera(0), worldPosition(glass))).toBe(false);
    expect(onScreen(driverCamera(-c.maxLookYaw), worldPosition(glass))).toBe(true);
    expect(unobstructed(car, glass)).toBe(true);
  });

  it("keeps every cockpit mesh on the cockpit layer, out of the mirror camera's sight", () => {
    const { cockpit } = buildCockpit();
    const mirrors = new RearViewMirrors();
    let meshes = 0;
    cockpit.group.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        meshes += 1;
        expect(object.layers.isEnabled(COCKPIT_LAYER)).toBe(true);
        expect(object.layers.isEnabled(0)).toBe(false);
        expect(mirrors.camera.layers.test(object.layers)).toBe(false);
      }
    });
    expect(meshes).toBeGreaterThan(20);
  });

  it("keeps the cockpit light: under 16k triangles and under 120 meshes", () => {
    const { cockpit } = buildCockpit();
    let meshes = 0;
    let triangles = 0;
    cockpit.group.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        meshes += 1;
        const geometry = object.geometry as THREE.BufferGeometry;
        const count = geometry.index ? geometry.index.count : geometry.getAttribute("position").count;
        triangles += count / 3;
      }
    });
    expect(triangles).toBeLessThan(16_000);
    expect(meshes).toBeLessThan(120);
  });

  it("shows the rear camera image on the glass when a texture is given", () => {
    const mirrors = new RearViewMirrors();
    const cockpit = new Cockpit(mirrors.texture);
    const glass = cockpit.group.getObjectByName(CockpitPart.mirrorRear) as THREE.Mesh;
    expect((glass.material as THREE.MeshBasicMaterial).map).toBe(mirrors.texture);
  });
});

describe("gauges", () => {
  it("rests the speedometer needle at zero and swings it clockwise with speed", () => {
    const { cockpit } = buildCockpit();
    const needle = part(cockpit, CockpitPart.speedNeedle);
    expect(needle.rotation.z).toBeCloseTo(needleAngle(0), 6);

    // Half of the 160 km/h dial points straight up.
    cockpit.setInstruments(80 / 3.6, 1);
    expect(needle.rotation.z).toBeCloseTo(0, 6);

    cockpit.setInstruments(160 / 3.6, 1);
    expect(needle.rotation.z).toBeCloseTo(needleAngle(1), 6);
  });

  it("shows the gear and the speed in km/h on the display", () => {
    const { cockpit } = buildCockpit();
    expect(cockpit.readout).toMatchObject({ gear: "N", kmh: 0 });
    cockpit.setInstruments(0, 1);
    expect(cockpit.readout.gear).toBe("1");
    cockpit.setInstruments(25, 1);
    expect(cockpit.readout).toMatchObject({ gear: "4", kmh: 90 });
    cockpit.setInstruments(-3, 0);
    expect(cockpit.readout).toMatchObject({ gear: "R", kmh: 11 });
  });

  it("lights the headlight, handbrake, horn, turn signal and damage lamps", () => {
    const { cockpit } = buildCockpit();
    expect(cockpit.readout).toMatchObject({ headlights: false, handbrake: false, horn: false });
    cockpit.setIndicators({
      headlights: true,
      handbrake: true,
      horn: true,
      signalLeft: true,
      signalRight: false,
      damaged: true,
      lowFuel: true,
      engineOff: true,
    });
    cockpit.setInstruments(10, 0);
    expect(cockpit.readout).toMatchObject({
      headlights: true,
      handbrake: true,
      horn: true,
      signalLeft: true,
      signalRight: false,
      damaged: true,
      lowFuel: true,
      engineOff: true,
    });
  });

  it("points the fuel needle at the fuel level, from E (0) to F (1)", () => {
    const { cockpit } = buildCockpit();
    const needle = part(cockpit, CockpitPart.fuelNeedle);
    cockpit.setFuel(1);
    expect(needle.rotation.z).toBeCloseTo(needleAngle(1), 6);
    cockpit.setFuel(0.5);
    expect(needle.rotation.z).toBeCloseTo(0, 6);
    cockpit.setFuel(-0.2);
    expect(needle.rotation.z).toBeCloseTo(needleAngle(0), 6);
  });

  it("rests the rev counter at zero with the engine off, flickers it low while cranking, and says so", () => {
    const { cockpit } = buildCockpit();
    const needle = part(cockpit, CockpitPart.tachNeedle);
    cockpit.setEngine("off");
    cockpit.setInstruments(0, 1);
    expect(needle.rotation.z).toBeCloseTo(needleAngle(0), 6);
    expect(cockpit.readout.message).toBe("ENGINE OFF");

    cockpit.setEngine("cranking");
    expect(cockpit.readout.message).toBe("STARTING");
    const seen = new Set<number>();
    for (let i = 0; i < 6; i += 1) {
      cockpit.setInstruments(0, 0);
      // Below about 1500 rpm on the 8000 rpm dial, and above zero.
      expect(needle.rotation.z).toBeLessThan(needleAngle(0));
      expect(needle.rotation.z).toBeGreaterThan(needleAngle(0.19));
      seen.add(Number(needle.rotation.z.toFixed(4)));
    }
    expect(seen.size).toBeGreaterThan(2);

    cockpit.setEngine("running");
    expect(cockpit.readout.message).toBe("");
    cockpit.setInstruments(0, 1);
    expect(needle.rotation.z).toBeLessThan(needleAngle(0.2));
  });

  it("reads reverse speed on the speedometer too", () => {
    const { cockpit } = buildCockpit();
    cockpit.setInstruments(-5, 0);
    const forward = buildCockpit().cockpit;
    forward.setInstruments(5, 0);
    expect(part(cockpit, CockpitPart.speedNeedle).rotation.z).toBeCloseTo(
      part(forward, CockpitPart.speedNeedle).rotation.z,
      6,
    );
  });

  it("moves the rev counter when the throttle is pressed at rest", () => {
    const { cockpit } = buildCockpit();
    const needle = part(cockpit, CockpitPart.tachNeedle);
    cockpit.setInstruments(0, 0);
    const idle = needle.rotation.z;
    cockpit.setInstruments(0, 1);
    expect(needle.rotation.z).toBeLessThan(idle);
  });
});
