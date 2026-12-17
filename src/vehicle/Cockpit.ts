import * as THREE from "three";
import { GameConfig } from "../core/GameConfig";
import { clamp } from "./CockpitMotion";

/**
 * Low-poly interior and bonnet seen from the driver's seat.
 * Coordinates are local to the car: the driver looks towards -Z, and y = 0 is the road.
 * The driver's eyes are at GameConfig.cockpit (about 1.15 m high, 0.35 m forward of centre).
 *
 * Layout rule: nothing may block the road ahead between the horizon and about 8 degrees
 * below it, across ±30 degrees left and right. `tests/unit/CockpitView.test.ts` checks this.
 */
export class Cockpit {
  /** Everything in the cockpit, to be added to the car's object. */
  readonly group = new THREE.Group();

  private readonly wheelPivot = new THREE.Group();

  constructor() {
    const dash = 0x2b3138;
    const trim = 0x2a2f36;

    // Dashboard: top at 0.82 m, from 0.85 m to 1.15 m ahead of centre. Fills the bottom of the view.
    this.addBox(1.5, 0.3, 0.3, dash, 0, 0.67, -1.0);

    // Bonnet (hood): top at 0.80 m, from 1.25 m to 2.45 m ahead. Shows where the car's front is.
    this.addBox(1.7, 0.08, 1.2, 0x8e2d24, 0, 0.76, -1.85);

    // Windscreen pillars on each side, outside the forward view.
    this.addBox(0.08, 0.75, 0.08, trim, -0.85, 1.2, -0.95);
    this.addBox(0.08, 0.75, 0.08, trim, 0.85, 1.2, -0.95);

    // Side mirrors.
    this.addBox(0.12, 0.1, 0.2, trim, -1.0, 1.1, -0.55);
    this.addBox(0.12, 0.1, 0.2, trim, 1.0, 1.1, -0.55);

    // Steering wheel: centre about 0.45 m ahead of the eyes and 0.35 m below them,
    // tilted back towards the dashboard. The tilt is on an outer group, so steering
    // only spins the inner pivot.
    const wheelMount = new THREE.Group();
    wheelMount.position.set(0, 0.8, -0.8);
    wheelMount.rotation.x = -0.35;
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.17, 0.02, 8, 24),
      new THREE.MeshLambertMaterial({ color: 0x1a1a1a }),
    );
    const spoke = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 0.025, 0.03),
      new THREE.MeshLambertMaterial({ color: 0x1a1a1a }),
    );
    this.wheelPivot.add(ring, spoke);
    wheelMount.add(this.wheelPivot);
    this.group.add(wheelMount);
  }

  /**
   * Turn the wheel to match steering. A right turn (steer > 0) turns the wheel clockwise
   * as seen by the driver, which is a negative rotation about Z.
   */
  setSteer(steer: number): void {
    this.wheelPivot.rotation.z = -clamp(steer, -1, 1) * GameConfig.cockpit.wheelMaxRotation;
  }

  private addBox(
    width: number,
    height: number,
    depth: number,
    color: number,
    x: number,
    y: number,
    z: number,
  ): void {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(width, height, depth),
      new THREE.MeshLambertMaterial({ color }),
    );
    mesh.position.set(x, y, z);
    this.group.add(mesh);
  }
}
