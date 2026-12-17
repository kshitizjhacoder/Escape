import * as THREE from "three";
import { REST_STATE, type VehicleState } from "./VehiclePhysics";

/**
 * The player's car: its physics state and its 3D object.
 * The physics state is the source of truth. The 3D object only shows it.
 */
export class PlayerVehicle {
  /** Root object of the car in the scene. */
  readonly object: THREE.Group;

  private state: VehicleState = REST_STATE;

  constructor(scene: THREE.Scene) {
    this.object = new THREE.Group();

    // Placeholder body until the car model is built. Replaced in the cockpit feature.
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(2, 1, 4),
      new THREE.MeshLambertMaterial({ color: 0xc0392b }),
    );
    body.position.y = 0.5;
    this.object.add(body);

    scene.add(this.object);
    this.syncObject();
  }

  get currentState(): VehicleState {
    return this.state;
  }

  setState(next: VehicleState): void {
    this.state = next;
    this.syncObject();
  }

  reset(): void {
    this.setState(REST_STATE);
  }

  /**
   * Physics heading 0 faces -Z, and positive heading turns right.
   * Three.js rotation.y turns the other way, so the sign is flipped here.
   */
  private syncObject(): void {
    this.object.position.set(this.state.x, 0, this.state.z);
    this.object.rotation.y = -this.state.heading;
  }
}
