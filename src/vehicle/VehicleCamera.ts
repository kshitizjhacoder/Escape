import * as THREE from "three";
import { GameConfig } from "../core/GameConfig";
import { approach, clampLookYaw, cockpitSway, lowPass } from "./CockpitMotion";
import type { VehicleState } from "./VehiclePhysics";

/**
 * Cockpit camera. It is a child of the car, so it always stays inside the car.
 * Look-around only turns the view sideways, within the cabin limits.
 */
export class VehicleCamera {
  private lookYaw = 0;
  private smoothedAccel = 0;
  private previousSpeed: number | null = null;

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    // Yaw (look-around) first, then pitch and roll, so the look turns the view around the car.
    camera.rotation.order = "YXZ";
  }

  /** Attach the camera to the car at the driver's eye position (left seat: left-hand drive). */
  mountTo(car: THREE.Object3D): void {
    const c = GameConfig.cockpit;
    car.add(this.camera);
    this.camera.position.set(c.eyeSide, c.eyeHeight, c.eyeForward);
  }

  /** Current look-around angle in radians. Positive looks to the right. */
  get currentLookYaw(): number {
    return this.lookYaw;
  }

  /**
   * Update look-around and sway for one rendered frame.
   * While `lookHeld` is true, the view turns with the steering input. Releasing it turns the view back to forward.
   */
  update(dt: number, state: VehicleState, steer: number, lookHeld: boolean, maxSpeed: number): void {
    if (!(dt > 0)) {
      return;
    }
    const c = GameConfig.cockpit;

    const target = lookHeld ? clampLookYaw(steer * c.maxLookYaw) : 0;
    this.lookYaw = clampLookYaw(approach(this.lookYaw, target, c.lookYawRate * dt));

    const rawAccel = this.previousSpeed === null ? 0 : (state.speed - this.previousSpeed) / dt;
    this.previousSpeed = state.speed;
    this.smoothedAccel = lowPass(this.smoothedAccel, rawAccel, dt, c.swayRate);

    const sway = cockpitSway(this.smoothedAccel, steer, state.speed, maxSpeed);
    // A positive rotation about Y turns the view to the left, so the look angle is negated.
    this.camera.rotation.set(c.basePitch + sway.pitch, -this.lookYaw, sway.roll);
  }
}
