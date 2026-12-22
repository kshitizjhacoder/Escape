import type { DriveInput } from "../src/net/protocol";
import { BLINK_PERIOD_MS, TurnSignal } from "../src/vehicle/TurnSignal";
import { steerFromDrag, WHEEL_VISUAL_DEGREES } from "./controls";

export interface ControlElements {
  readonly steerPad: HTMLElement;
  readonly wheel: HTMLElement | SVGElement;
  readonly gas: HTMLElement;
  readonly brake: HTMLElement;
  readonly handbrake: HTMLElement;
  readonly horn: HTMLElement;
  readonly lights: HTMLElement;
  readonly engine: HTMLElement;
  readonly signalLeft: HTMLElement;
  readonly signalRight: HTMLElement;
  /** Gear shift buttons, shown in TILT mode above the pedals (UP over GAS, DOWN over BRAKE). */
  readonly shiftUp: HTMLElement;
  readonly shiftDown: HTMLElement;
}

type Pedal = "gas" | "brake" | "handbrake" | "horn" | "lights" | "engine" | "shiftUp" | "shiftDown";

/** WHEEL: drag a thumb on the steering area. TILT: turn the phone like a steering wheel. */
export type SteerMode = "wheel" | "tilt";

/**
 * Touch controls with real multi-touch: one thumb steers while the other works the pedals.
 *
 * - Steering (WHEEL mode): put a thumb anywhere on the wheel area and drag left or right.
 *   Letting go returns the wheel to straight ahead. In TILT mode the steering comes from the
 *   tilt sensors (`setTiltSteering`) and the wheel area only shows it.
 * - Gas, brake, handbrake, horn, lights and engine are held: pressed while a finger is on them.
 *   (The game switches the headlights, or the ignition, each time that button goes down.)
 * - In TILT mode the thumbs work the pedals and the gears: BRAKE under the left thumb with
 *   shift DOWN above it, GAS under the right thumb with shift UP above it. The shift buttons are
 *   held like the others; the game shifts once each time one goes down. TILT mode also asks the
 *   game for the manual gearbox (`manual` in the input).
 * - The arrow buttons work the turn signal: tap one to flash that side, tap again to stop.
 *   The signal stops by itself when the wheel comes back after the turn, and the arrow
 *   flashes on the phone while it is on.
 *
 * Every control lets go when its finger lifts or is cancelled, and everything lets go when
 * the page is hidden or loses focus, so a control can never stay stuck on.
 * Moves and lifts are watched on the whole window, so a thumb that slides off a control
 * is still tracked until it lifts.
 */
export class TouchControls {
  private steerPointer: { id: number; startX: number } | null = null;
  private steering = 0;
  private readonly pedalPointers = new Map<number, Pedal>();
  private enabled = false;
  private mode: SteerMode = "wheel";
  private readonly signal = new TurnSignal();
  private blinkTimer: number | null = null;

  constructor(
    private readonly els: ControlElements,
    private readonly onChange: (state: DriveInput) => void,
  ) {
    els.steerPad.addEventListener("pointerdown", this.onSteerDown);
    for (const [pedal, el] of [
      ["gas", els.gas],
      ["brake", els.brake],
      ["handbrake", els.handbrake],
      ["horn", els.horn],
      ["lights", els.lights],
      ["engine", els.engine],
      ["shiftUp", els.shiftUp],
      ["shiftDown", els.shiftDown],
    ] as const) {
      el.addEventListener("pointerdown", (event) => this.onPedalDown(event, pedal));
    }
    for (const [side, el] of [
      ["left", els.signalLeft],
      ["right", els.signalRight],
    ] as const) {
      el.addEventListener("pointerdown", (event) => {
        if (!this.enabled) return;
        event.preventDefault();
        this.signal.press(side, performance.now());
        if ("vibrate" in navigator) navigator.vibrate(15);
        this.emit();
      });
    }
    window.addEventListener("pointermove", this.onMove);
    window.addEventListener("pointerup", this.onUp);
    window.addEventListener("pointercancel", this.onUp);
    window.addEventListener("blur", this.releaseAll);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.releaseAll();
    });
    // Stop long-press menus and text selection on the controls.
    for (const el of [
      els.steerPad,
      els.gas,
      els.brake,
      els.handbrake,
      els.horn,
      els.lights,
      els.engine,
      els.signalLeft,
      els.signalRight,
      els.shiftUp,
      els.shiftDown,
    ]) {
      el.addEventListener("contextmenu", (event) => event.preventDefault());
    }
  }

  get state(): DriveInput {
    const pedals = new Set(this.pedalPointers.values());
    return {
      steering: this.steering,
      throttle: pedals.has("gas") ? 1 : 0,
      brake: pedals.has("brake") ? 1 : 0,
      handbrake: pedals.has("handbrake"),
      horn: pedals.has("horn"),
      lights: pedals.has("lights"),
      engine: pedals.has("engine"),
      indicator: this.signal.state,
      shiftUp: pedals.has("shiftUp"),
      shiftDown: pedals.has("shiftDown"),
      manual: this.mode === "tilt",
    };
  }

  get steerMode(): SteerMode {
    return this.mode;
  }

  /** Switch between dragging the wheel and tilting the phone. Starts from straight ahead. */
  setSteerMode(mode: SteerMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.steerPointer = null;
    this.steering = 0;
    // The shift buttons are only shown in TILT mode: let go of any held one.
    for (const [id, pedal] of this.pedalPointers) {
      if (pedal === "shiftUp" || pedal === "shiftDown") this.pedalPointers.delete(id);
    }
    this.els.steerPad.classList.toggle("is-tilt", mode === "tilt");
    this.emit();
  }

  /** Steering from the tilt sensors (-1…1). Used only in TILT mode while enabled. */
  setTiltSteering(steering: number): void {
    if (this.mode !== "tilt" || !this.enabled) return;
    const clamped = Number.isFinite(steering) ? Math.max(-1, Math.min(1, steering)) : 0;
    if (clamped === this.steering) return;
    this.steering = clamped;
    this.emit();
  }

  /** Controls only respond while paired with the game. Disabling lets go of everything. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.releaseAll();
  }

  readonly releaseAll = (): void => {
    this.steerPointer = null;
    this.steering = 0;
    this.pedalPointers.clear();
    this.signal.set("off", performance.now());
    this.emit();
  };

  private readonly onSteerDown = (event: PointerEvent): void => {
    if (!this.enabled || this.mode !== "wheel" || this.steerPointer !== null) return;
    event.preventDefault();
    this.steerPointer = { id: event.pointerId, startX: event.clientX };
    this.emit();
  };

  private onPedalDown(event: PointerEvent, pedal: Pedal): void {
    if (!this.enabled) return;
    if ((pedal === "shiftUp" || pedal === "shiftDown") && this.mode !== "tilt") return;
    event.preventDefault();
    this.pedalPointers.set(event.pointerId, pedal);
    if ("vibrate" in navigator) {
      if (pedal === "shiftUp" || pedal === "shiftDown") navigator.vibrate(18);
      else if (pedal === "handbrake" || pedal === "lights" || pedal === "engine") navigator.vibrate(25);
    }
    this.emit();
  }

  private readonly onMove = (event: PointerEvent): void => {
    if (this.steerPointer === null || event.pointerId !== this.steerPointer.id) return;
    const steering = steerFromDrag(event.clientX - this.steerPointer.startX, this.els.steerPad.clientWidth);
    if (steering !== this.steering) {
      this.steering = steering;
      this.emit();
    }
  };

  private readonly onUp = (event: PointerEvent): void => {
    let changed = false;
    if (this.steerPointer !== null && event.pointerId === this.steerPointer.id) {
      this.steerPointer = null;
      this.steering = 0;
      changed = true;
    }
    if (this.pedalPointers.delete(event.pointerId)) changed = true;
    if (changed) this.emit();
  };

  private emit(): void {
    // Straightening the wheel after a turn switches the signal off.
    this.signal.update(this.steering, performance.now());
    const s = this.state;
    this.els.wheel.style.transform = `rotate(${s.steering * WHEEL_VISUAL_DEGREES}deg)`;
    this.els.steerPad.classList.toggle("is-active", this.steerPointer !== null);
    this.els.gas.classList.toggle("is-pressed", s.throttle > 0);
    this.els.brake.classList.toggle("is-pressed", s.brake > 0);
    this.els.handbrake.classList.toggle("is-pressed", s.handbrake);
    this.els.horn.classList.toggle("is-pressed", s.horn);
    this.els.lights.classList.toggle("is-pressed", s.lights);
    this.els.engine.classList.toggle("is-pressed", s.engine);
    this.els.shiftUp.classList.toggle("is-pressed", s.shiftUp);
    this.els.shiftDown.classList.toggle("is-pressed", s.shiftDown);
    this.els.signalLeft.classList.toggle("is-on", s.indicator === "left");
    this.els.signalRight.classList.toggle("is-on", s.indicator === "right");
    this.flash(s.indicator !== "off");
    this.onChange(s);
  }

  /** Flash the active arrow in step with the signal, as the dashboard does. */
  private flash(on: boolean): void {
    if (!on) {
      if (this.blinkTimer !== null) window.clearInterval(this.blinkTimer);
      this.blinkTimer = null;
      this.els.signalLeft.classList.remove("is-lit");
      this.els.signalRight.classList.remove("is-lit");
      return;
    }
    const paint = (): void => {
      const lit = this.signal.lampOn(performance.now());
      this.els.signalLeft.classList.toggle("is-lit", lit && this.signal.state === "left");
      this.els.signalRight.classList.toggle("is-lit", lit && this.signal.state === "right");
    };
    paint();
    if (this.blinkTimer === null) this.blinkTimer = window.setInterval(paint, BLINK_PERIOD_MS / 14);
  }
}
