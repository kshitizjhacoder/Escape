import * as THREE from "three";
import { needleAngle } from "./CockpitMotion";

/**
 * Pictures for the instrument cluster, drawn on a canvas: dial faces with numbers, and the
 * digital display with the gear, the speed and the warning lights.
 * Unit tests run without a browser; there every function returns null and the gauges are plain.
 */

export function canDraw(): boolean {
  return typeof document !== "undefined" && typeof document.createElement === "function";
}

function newCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (!canDraw()) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  return ctx ? [canvas, ctx] : null;
}

function toTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Canvas direction of a needle at `fraction` of full scale, from the dial centre. */
function direction(fraction: number): [number, number] {
  const a = needleAngle(fraction);
  // The needle points along (-sin a, cos a) with y up; canvas y grows downwards.
  return [-Math.sin(a), -Math.cos(a)];
}

export interface DialFace {
  /** Full-scale value. */
  readonly max: number;
  /** A numbered tick every `step`. */
  readonly step: number;
  /** Small ticks between numbered ones. */
  readonly minor: number;
  /** Values from here up are marked red. */
  readonly redFrom: number | null;
  /** Small text under the centre, such as "km/h". */
  readonly caption: string;
}

export const SPEEDO_FACE: DialFace = { max: 160, step: 20, minor: 4, redFrom: null, caption: "km/h" };
export const TACH_FACE: DialFace = { max: 8, step: 1, minor: 4, redFrom: 6.5, caption: "x1000 rpm" };

/** A round dial with ticks, numbers and a caption. */
export function dialTexture(face: DialFace): THREE.CanvasTexture | null {
  const made = newCanvas(256, 256);
  if (!made) return null;
  const [canvas, ctx] = made;
  const c = 128;

  // Matte black face, a shade lighter in the middle, like a lit dial seen through glass.
  const bg = ctx.createRadialGradient(c, c - 20, 8, c, c, 128);
  bg.addColorStop(0, "#1a1d21");
  bg.addColorStop(0.75, "#0c0e10");
  bg.addColorStop(1, "#050607");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 256);

  const [sx, sy] = direction(0);
  const [ex, ey] = direction(1);
  const start = Math.atan2(sy, sx);
  const end = Math.atan2(ey, ex);
  // A thin track along the outside of the scale.
  ctx.strokeStyle = "rgba(220, 226, 232, 0.55)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(c, c, 119, start, end);
  ctx.stroke();

  if (face.redFrom !== null) {
    // Red band over the top of the range.
    ctx.strokeStyle = "rgba(230, 52, 34, 0.95)";
    ctx.lineWidth = 12;
    ctx.beginPath();
    const [ax, ay] = direction(face.redFrom / face.max);
    ctx.arc(c, c, 112, Math.atan2(ay, ax), end);
    ctx.stroke();
  }

  const ticks = Math.round((face.max / face.step) * face.minor);
  for (let i = 0; i <= ticks; i += 1) {
    const value = (i / ticks) * face.max;
    const major = i % face.minor === 0;
    const half = !major && face.minor % 2 === 0 && i % (face.minor / 2) === 0;
    const [dx, dy] = direction(value / face.max);
    const red = face.redFrom !== null && value >= face.redFrom - 1e-9;
    ctx.strokeStyle = red ? "#ff6448" : "#f2f4f6";
    ctx.lineWidth = major ? 6 : half ? 3 : 2;
    const inner = major ? 94 : half ? 102 : 107;
    ctx.beginPath();
    ctx.moveTo(c + dx * inner, c + dy * inner);
    ctx.lineTo(c + dx * 119, c + dy * 119);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = red ? "#ff7a5c" : "#ffffff";
      ctx.font = `bold ${face.max >= 100 ? 27 : 34}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(Math.round(value)), c + dx * 72, c + dy * 72);
    }
  }

  ctx.fillStyle = "#c9cfd6";
  ctx.font = "bold 17px Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(face.caption, c, c + 50);
  return toTexture(canvas);
}

/** A small half-dial with a letter at each end, such as E and F for the fuel gauge. */
export function smallDialTexture(low: string, high: string, icon: string): THREE.CanvasTexture | null {
  const made = newCanvas(128, 128);
  if (!made) return null;
  const [canvas, ctx] = made;
  const c = 64;
  const bg = ctx.createRadialGradient(c, c - 10, 4, c, c, 64);
  bg.addColorStop(0, "#181b1f");
  bg.addColorStop(1, "#060708");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i <= 8; i += 1) {
    const [dx, dy] = direction(i / 8);
    const major = i % 2 === 0;
    ctx.strokeStyle = i <= 1 ? "#ff5a3c" : "#f2f4f6";
    ctx.lineWidth = major ? 5 : 3;
    ctx.beginPath();
    ctx.moveTo(c + dx * (major ? 42 : 48), c + dy * (major ? 42 : 48));
    ctx.lineTo(c + dx * 58, c + dy * 58);
    ctx.stroke();
  }
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 24px Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const [lx, ly] = direction(0);
  const [hx, hy] = direction(1);
  ctx.fillText(low, c + lx * 28, c + ly * 28);
  ctx.fillText(high, c + hx * 28, c + hy * 28);
  ctx.fillStyle = "#c9cfd6";
  ctx.font = "bold 16px Arial, sans-serif";
  ctx.fillText(icon, c, c + 30);
  return toTexture(canvas);
}

/** What the digital display shows. */
export interface DashReadout {
  /** "R", "N" or "1" to "5". */
  readonly gear: string;
  /** Gearbox: "A" automatic or "M" manual, shown small beside the gear. */
  readonly gearMode: "A" | "M";
  /** Speed in whole km/h. */
  readonly kmh: number;
  readonly headlights: boolean;
  readonly handbrake: boolean;
  readonly horn: boolean;
  /** Turn signal lamps, lit at this moment (they flash). */
  readonly signalLeft: boolean;
  readonly signalRight: boolean;
  /** Damage warning: the car is badly damaged. */
  readonly damaged: boolean;
  /** Fuel warning (amber pump): the tank is nearly empty. */
  readonly lowFuel: boolean;
  /** Engine stopped: the battery and oil lamps are lit (red), as with the key on in a real car. */
  readonly engineOff: boolean;
  /** A short message across the top of the display, such as "ENGINE OFF"; empty for none. */
  readonly message: string;
}

export const BLANK_READOUT: DashReadout = {
  gear: "N",
  gearMode: "A",
  kmh: 0,
  headlights: false,
  handbrake: false,
  horn: false,
  signalLeft: false,
  signalRight: false,
  damaged: false,
  lowFuel: false,
  engineOff: false,
  message: "",
};

/** Display colours: amber digits on a dark smoked panel, as in late-1980s digital dashes. */
const LCD = {
  back: "#07090b",
  frame: "#2a2219",
  label: "#8a7660",
  gear: "#ffb13d",
  reverse: "#ff6a3d",
  speed: "#ffe6c2",
  unlit: "#221d18",
  message: "#ffb13d",
} as const;

/** The digital display between the dials. Redrawn only when what it shows changes. */
export class DashDisplay {
  readonly texture: THREE.CanvasTexture | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private shown = "";
  private current: DashReadout = BLANK_READOUT;

  constructor() {
    const made = newCanvas(256, 168);
    this.texture = made ? toTexture(made[0]) : null;
    this.ctx = made ? made[1] : null;
    this.show(BLANK_READOUT);
  }

  get readout(): DashReadout {
    return this.current;
  }

  show(readout: DashReadout): void {
    this.current = readout;
    const key = [
      readout.gear,
      readout.gearMode,
      readout.kmh,
      readout.headlights,
      readout.handbrake,
      readout.horn,
      readout.signalLeft,
      readout.signalRight,
      readout.damaged,
      readout.lowFuel,
      readout.engineOff,
      readout.message,
    ].join("|");
    if (key === this.shown) return;
    this.shown = key;
    const ctx = this.ctx;
    if (!ctx || !this.texture) return;

    // Smoked panel with a faint warm frame.
    const bg = ctx.createLinearGradient(0, 0, 0, 168);
    bg.addColorStop(0, "#0d0f12");
    bg.addColorStop(1, LCD.back);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 168);
    ctx.strokeStyle = LCD.frame;
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 252, 164);
    ctx.strokeStyle = "#16130f";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(10, 122);
    ctx.lineTo(246, 122);
    ctx.stroke();

    // Top row: a message (engine off, starting) or the gear label; damage warning on the right.
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    if (readout.message) {
      ctx.fillStyle = LCD.message;
      ctx.font = "bold 20px Arial, sans-serif";
      ctx.fillText(readout.message, 112, 22);
    } else {
      ctx.fillStyle = LCD.label;
      ctx.font = "bold 16px Arial, sans-serif";
      ctx.fillText("GEAR", 58, 22);
    }
    this.warningIcon(ctx, 232, 24, readout.damaged);

    // Gear, large, on the left.
    ctx.textAlign = "center";
    ctx.fillStyle = readout.gear === "R" ? LCD.reverse : LCD.gear;
    ctx.font = "bold 76px Arial, sans-serif";
    ctx.fillText(readout.gear, 58, 76);
    // Gearbox mode beside it: A (automatic, dim) or M (manual, lit like the gear).
    ctx.textAlign = "left";
    ctx.fillStyle = readout.gearMode === "M" ? LCD.gear : LCD.label;
    ctx.font = "bold 22px Arial, sans-serif";
    ctx.fillText(readout.gearMode, 96, 96);

    // Speed in km/h on the right.
    ctx.fillStyle = LCD.speed;
    ctx.font = "bold 56px Arial, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(String(readout.kmh), 244, 70);
    ctx.fillStyle = LCD.label;
    ctx.font = "bold 16px Arial, sans-serif";
    ctx.fillText("km/h", 244, 106);

    // Lamps along the bottom: left arrow, headlights (green), handbrake (red), horn (amber),
    // fuel (amber), battery and oil (red), right arrow.
    this.arrowIcon(ctx, 18, 146, -1, readout.signalLeft);
    this.headlightIcon(ctx, 58, 146, readout.headlights);
    this.handbrakeIcon(ctx, 88, 146, readout.handbrake);
    this.hornIcon(ctx, 118, 146, readout.horn);
    this.fuelIcon(ctx, 148, 146, readout.lowFuel);
    this.batteryIcon(ctx, 178, 146, readout.engineOff);
    this.oilIcon(ctx, 208, 146, readout.engineOff);
    this.arrowIcon(ctx, 238, 146, 1, readout.signalRight);
    this.texture.needsUpdate = true;
  }

  /** A turn signal arrow pointing left (-1) or right (1), bright green while lit. */
  private arrowIcon(ctx: CanvasRenderingContext2D, x: number, y: number, dir: -1 | 1, on: boolean): void {
    ctx.fillStyle = on ? "#3dff7f" : LCD.unlit;
    ctx.beginPath();
    ctx.moveTo(x + dir * 13, y);
    ctx.lineTo(x + dir * 1, y - 11);
    ctx.lineTo(x + dir * 1, y - 5);
    ctx.lineTo(x - dir * 11, y - 5);
    ctx.lineTo(x - dir * 11, y + 5);
    ctx.lineTo(x + dir * 1, y + 5);
    ctx.lineTo(x + dir * 1, y + 11);
    ctx.closePath();
    ctx.fill();
  }

  /** Fuel pump: a body with a window and a hose, amber while lit. */
  private fuelIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#ffb02e" : LCD.unlit;
    ctx.fillStyle = colour;
    ctx.fillRect(x - 9, y - 11, 12, 22);
    ctx.fillStyle = on ? "#3a2400" : LCD.back;
    ctx.fillRect(x - 6, y - 8, 6, 6);
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x + 3, y - 6);
    ctx.lineTo(x + 8, y - 6);
    ctx.lineTo(x + 8, y + 6);
    ctx.lineTo(x + 11, y + 6);
    ctx.lineTo(x + 11, y - 9);
    ctx.stroke();
  }

  /** Battery: a box with two terminals and + / -, red while lit. */
  private batteryIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#ff3b2f" : LCD.unlit;
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(x - 11, y - 7, 22, 16);
    ctx.fillRect(x - 9, y - 11, 5, 4);
    ctx.fillRect(x + 4, y - 11, 5, 4);
    ctx.beginPath();
    ctx.moveTo(x - 8, y + 1);
    ctx.lineTo(x - 2, y + 1);
    ctx.moveTo(x - 5, y - 2);
    ctx.lineTo(x - 5, y + 4);
    ctx.moveTo(x + 2, y + 1);
    ctx.lineTo(x + 8, y + 1);
    ctx.stroke();
  }

  /** Oil can with a drip, red while lit. */
  private oilIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#ff3b2f" : LCD.unlit;
    ctx.fillStyle = colour;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x - 12, y - 4);
    ctx.lineTo(x + 2, y - 4);
    ctx.lineTo(x + 12, y - 8);
    ctx.lineTo(x + 4, y + 7);
    ctx.lineTo(x - 12, y + 7);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(x - 7, y - 8, 4, 4);
    ctx.beginPath();
    ctx.arc(x + 12, y + 6, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  private warningIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    if (!on) return;
    ctx.fillStyle = "#ff4433";
    ctx.beginPath();
    ctx.moveTo(x, y - 14);
    ctx.lineTo(x + 15, y + 12);
    ctx.lineTo(x - 15, y + 12);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = LCD.back;
    ctx.font = "bold 18px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("!", x, y + 3);
  }

  private headlightIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#3be37a" : LCD.unlit;
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x + 3, y, 10, -Math.PI / 2, Math.PI / 2);
    ctx.closePath();
    ctx.fill();
    for (const dy of [-7, 0, 7]) {
      ctx.beginPath();
      ctx.moveTo(x - 2, y + dy);
      ctx.lineTo(x - 13, y + dy + 2);
      ctx.stroke();
    }
  }

  private handbrakeIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#ff3b2f" : LCD.unlit;
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 12, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = "bold 16px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("P", x, y + 1);
  }

  private hornIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#ffc23d" : LCD.unlit;
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.moveTo(x - 12, y - 5);
    ctx.lineTo(x - 5, y - 5);
    ctx.lineTo(x + 5, y - 11);
    ctx.lineTo(x + 5, y + 11);
    ctx.lineTo(x - 5, y + 5);
    ctx.lineTo(x - 12, y + 5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x + 6, y, 8, -0.8, 0.8);
    ctx.stroke();
  }
}
