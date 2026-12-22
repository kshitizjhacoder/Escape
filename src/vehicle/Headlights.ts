import * as THREE from "three";
import { GameConfig } from "../core/GameConfig";

/** Where the two headlamps sit on the car, in car-local metres (the car faces -Z). */
export const HEADLAMP_POSITIONS: readonly [number, number, number][] = [
  // Just ahead of the round headlamp lenses of the exterior model (CarModel: centres x ±0.6,
  // y 0.655, lens fronts at z ≈ -1.92).
  [-0.6, 0.655, -1.97],
  [0.6, 0.655, -1.97],
];

/**
 * The car's headlights: two spotlights on the front of the car, aimed down the road ahead.
 * The lights always exist and are only dimmed to zero when off, so switching them never makes
 * the renderer rebuild its shaders (which would stall a frame).
 */
export class Headlights {
  readonly lights: THREE.SpotLight[] = [];
  private on = false;

  constructor(car: THREE.Object3D) {
    const c = GameConfig.lights;
    for (const [x, y, z] of HEADLAMP_POSITIONS) {
      const spot = new THREE.SpotLight(0xfff3dc, 0, c.headlightRange, c.headlightAngle, c.headlightPenumbra, 1.6);
      spot.position.set(x, y, z);
      // Aim slightly outwards and down at the road ahead.
      spot.target.position.set(x * 1.6, 0, z - c.headlightAim);
      car.add(spot, spot.target);
      this.lights.push(spot);
    }
  }

  get isOn(): boolean {
    return this.on;
  }

  set(on: boolean): void {
    this.on = on;
    for (const spot of this.lights) spot.intensity = on ? GameConfig.lights.headlightIntensity : 0;
  }

  toggle(): void {
    this.set(!this.on);
  }
}
