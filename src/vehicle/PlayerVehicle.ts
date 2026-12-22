import * as THREE from "three";
import { GameConfig } from "../core/GameConfig";
import { REST_STATE, type VehicleState } from "./VehiclePhysics";

/** Where the car starts and where R puts it back: at rest in the centre of the left lane. */
export const SPAWN_STATE: VehicleState = { ...REST_STATE, x: GameConfig.world.spawnX };

/** How the body sits on its suspension: height above flat road (m), nose-up pitch, right-side-up roll (rad). */
export interface BodyPose {
  readonly height: number;
  readonly pitch: number;
  readonly roll: number;
}

export const LEVEL_POSE: BodyPose = { height: 0, pitch: 0, roll: 0 };

/**
 * The player's car: its physics state and its 3D object.
 * The physics state is the source of truth. The 3D object only shows it.
 * The cockpit and the camera are added to `object` by the game, so they move with the car,
 * and they tilt with the body when it rides up a kerb (see `Suspension`).
 */
export class PlayerVehicle {
  /** Root object of the car in the scene. */
  readonly object: THREE.Group;

  private state: VehicleState = SPAWN_STATE;
  private pose: BodyPose = LEVEL_POSE;

  constructor(scene: THREE.Scene) {
    this.object = new THREE.Group();
    // Heading first (about world Y), then pitch about the car's own X, then roll about its own Z.
    this.object.rotation.order = "YXZ";
    scene.add(this.object);
    this.syncObject();
  }

  get currentState(): VehicleState {
    return this.state;
  }

  get currentPose(): BodyPose {
    return this.pose;
  }

  setState(next: VehicleState): void {
    this.state = next;
    this.syncObject();
  }

  /** Show the body's height and tilt from the suspension. */
  setPose(next: BodyPose): void {
    this.pose = next;
    this.syncObject();
  }

  reset(): void {
    this.pose = LEVEL_POSE;
    this.setState(SPAWN_STATE);
  }

  /**
   * Physics heading 0 faces -Z, and positive heading turns right.
   * Three.js rotation.y turns the other way, so the sign is flipped here.
   * The car looks along local -Z, so a positive rotation about X lifts the nose, and a positive
   * rotation about Z lifts the right side (+X): pitch and roll map straight across.
   */
  private syncObject(): void {
    this.object.position.set(this.state.x, this.pose.height, this.state.z);
    this.object.rotation.set(this.pose.pitch, -this.state.heading, this.pose.roll);
  }
}
