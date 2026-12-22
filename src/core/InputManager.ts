import type { VehicleInput } from "../vehicle/VehiclePhysics";

/** Keys that the game uses. Arrow keys and Space scroll the page by default, so they are blocked. */
const GAME_KEYS = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
  "KeyR",
  "KeyC",
  "KeyH",
  "KeyL",
  "KeyN",
  "KeyQ",
  "KeyE",
  "KeyI",
  "KeyV",
  "KeyX",
  "KeyZ",
]);

/**
 * Keyboard input for the game.
 * Tracks which keys are held. Phone input will be merged here later, so the
 * vehicle never needs to know where its input came from.
 */
export class InputManager {
  private readonly held = new Set<string>();
  private resetRequested = false;
  /** Keys pressed since they were last asked about (for toggles: L lights, N night, I ignition). */
  private readonly pressed = new Set<string>();

  constructor(private readonly target: Window) {
    target.addEventListener("keydown", this.handleKeyDown);
    target.addEventListener("keyup", this.handleKeyUp);
    target.addEventListener("blur", this.handleBlur);
  }

  /** Current driving input, read once per fixed simulation step. */
  readVehicleInput(): VehicleInput {
    const forward = this.isHeld("KeyW", "ArrowUp");
    const back = this.isHeld("KeyS", "ArrowDown");
    const right = this.isHeld("KeyD", "ArrowRight");
    const left = this.isHeld("KeyA", "ArrowLeft");
    return {
      throttle: forward ? 1 : 0,
      brake: back ? 1 : 0,
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      handbrake: this.held.has("Space"),
    };
  }

  /** True while C is held: the view looks around with A and D. */
  isLookHeld(): boolean {
    return this.held.has("KeyC");
  }

  /** True while H is held: the horn sounds. */
  isHornHeld(): boolean {
    return this.held.has("KeyH");
  }

  /** True once per press of L (headlights on or off). */
  consumeLightsToggle(): boolean {
    return this.pressed.delete("KeyL");
  }

  /** True once per press of I (ignition: engine on or off). */
  consumeIgnitionToggle(): boolean {
    return this.pressed.delete("KeyI");
  }

  /** True once per press of V (chase view or cockpit view). */
  consumeViewToggle(): boolean {
    return this.pressed.delete("KeyV");
  }

  /** True once per press of N (day or night). */
  consumeNightToggle(): boolean {
    return this.pressed.delete("KeyN");
  }

  /** "left" once per press of Q, "right" once per press of E (turn signals), else null. */
  consumeSignalPress(): "left" | "right" | null {
    if (this.pressed.delete("KeyQ")) return "left";
    if (this.pressed.delete("KeyE")) return "right";
    return null;
  }

  /** True once per press of X (shift up; the first press switches to the manual gearbox). */
  consumeShiftUp(): boolean {
    return this.pressed.delete("KeyX");
  }

  /** True once per press of Z (shift down; the first press switches to the manual gearbox). */
  consumeShiftDown(): boolean {
    return this.pressed.delete("KeyZ");
  }

  /** True once per press of R. Reading it clears the request. */
  consumeResetRequest(): boolean {
    const requested = this.resetRequested;
    this.resetRequested = false;
    return requested;
  }

  dispose(): void {
    this.target.removeEventListener("keydown", this.handleKeyDown);
    this.target.removeEventListener("keyup", this.handleKeyUp);
    this.target.removeEventListener("blur", this.handleBlur);
    this.held.clear();
    this.pressed.clear();
  }

  private isHeld(...codes: string[]): boolean {
    return codes.some((code) => this.held.has(code));
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (GAME_KEYS.has(event.code)) {
      event.preventDefault();
    }
    if (event.code === "KeyR" && !event.repeat) {
      this.resetRequested = true;
    }
    if (!event.repeat) this.pressed.add(event.code);
    this.held.add(event.code);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.held.delete(event.code);
  };

  /** Releasing all keys when the window loses focus stops the car. */
  private readonly handleBlur = (): void => {
    this.held.clear();
  };
}
