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

  const bg = ctx.createRadialGradient(c, c, 10, c, c, 128);
  bg.addColorStop(0, "#1c232b");
  bg.addColorStop(1, "#07090c");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 256);

  if (face.redFrom !== null) {
    // Red band over the top of the range.
    ctx.strokeStyle = "rgba(224, 65, 43, 0.85)";
    ctx.lineWidth = 10;
    ctx.beginPath();
    const [ax, ay] = direction(face.redFrom / face.max);
    const [bx, by] = direction(1);
    ctx.arc(c, c, 109, Math.atan2(ay, ax), Math.atan2(by, bx));
    ctx.stroke();
  }

  const ticks = Math.round((face.max / face.step) * face.minor);
  for (let i = 0; i <= ticks; i += 1) {
    const value = (i / ticks) * face.max;
    const major = i % face.minor === 0;
    const [dx, dy] = direction(value / face.max);
    const red = face.redFrom !== null && value >= face.redFrom - 1e-9;
    ctx.strokeStyle = red ? "#ff5a3c" : "#e8ecf0";
    ctx.lineWidth = major ? 5 : 2;
    const inner = major ? 96 : 106;
    ctx.beginPath();
    ctx.moveTo(c + dx * inner, c + dy * inner);
    ctx.lineTo(c + dx * 118, c + dy * 118);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = red ? "#ff7a5c" : "#f4f7fa";
      ctx.font = `bold ${face.max >= 100 ? 24 : 30}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(Math.round(value)), c + dx * 74, c + dy * 74);
    }
  }

  ctx.fillStyle = "#8fa3b5";
  ctx.font = "18px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(face.caption, c, c + 52);

  ctx.strokeStyle = "#aab3bb";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(c, c, 124, 0, Math.PI * 2);
  ctx.stroke();
  return toTexture(canvas);
}

/** A small half-dial with a letter at each end, such as E and F for the fuel gauge. */
export function smallDialTexture(low: string, high: string, icon: string): THREE.CanvasTexture | null {
  const made = newCanvas(128, 128);
  if (!made) return null;
  const [canvas, ctx] = made;
  const c = 64;
  ctx.fillStyle = "#0a0d10";
  ctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i <= 4; i += 1) {
    const [dx, dy] = direction(i / 4);
    ctx.strokeStyle = i === 0 ? "#ff5a3c" : "#e8ecf0";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(c + dx * 44, c + dy * 44);
    ctx.lineTo(c + dx * 58, c + dy * 58);
    ctx.stroke();
  }
  ctx.fillStyle = "#f4f7fa";
  ctx.font = "bold 22px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const [lx, ly] = direction(0);
  const [hx, hy] = direction(1);
  ctx.fillText(low, c + lx * 28, c + ly * 28);
  ctx.fillText(high, c + hx * 28, c + hy * 28);
  ctx.fillStyle = "#8fa3b5";
  ctx.font = "18px system-ui, sans-serif";
  ctx.fillText(icon, c, c + 30);
  ctx.strokeStyle = "#aab3bb";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(c, c, 61, 0, Math.PI * 2);
  ctx.stroke();
  return toTexture(canvas);
}

/** What the digital display shows. */
export interface DashReadout {
  /** "R", "N" or "1" to "5". */
  readonly gear: string;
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
}

export const BLANK_READOUT: DashReadout = {
  gear: "N",
  kmh: 0,
  headlights: false,
  handbrake: false,
  horn: false,
  signalLeft: false,
  signalRight: false,
  damaged: false,
};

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
      readout.kmh,
      readout.headlights,
      readout.handbrake,
      readout.horn,
      readout.signalLeft,
      readout.signalRight,
      readout.damaged,
    ].join("|");
    if (key === this.shown) return;
    this.shown = key;
    const ctx = this.ctx;
    if (!ctx || !this.texture) return;

    ctx.fillStyle = "#04101a";
    ctx.fillRect(0, 0, 256, 168);
    ctx.strokeStyle = "#1d3445";
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 252, 164);

    // Gear, large, on the left.
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillStyle = "#6c8597";
    ctx.font = "bold 18px system-ui, sans-serif";
    ctx.fillText("GEAR", 62, 24);
    ctx.fillStyle = readout.gear === "R" ? "#ffb347" : "#6fe0ff";
    ctx.font = "bold 84px system-ui, sans-serif";
    ctx.fillText(readout.gear, 62, 80);

    // Speed in km/h on the right.
    ctx.fillStyle = "#f4f7fa";
    ctx.font = "bold 58px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(String(readout.kmh), 242, 70);
    ctx.fillStyle = "#6c8597";
    ctx.font = "18px system-ui, sans-serif";
    ctx.fillText("km/h", 242, 112);

    // Lamps along the bottom: left arrow, headlights (green), handbrake (red), horn (amber), right arrow.
    this.arrowIcon(ctx, 22, 144, -1, readout.signalLeft);
    this.headlightIcon(ctx, 76, 144, readout.headlights);
    this.handbrakeIcon(ctx, 128, 144, readout.handbrake);
    this.hornIcon(ctx, 176, 144, readout.horn);
    this.arrowIcon(ctx, 234, 144, 1, readout.signalRight);
    // Damage warning (red triangle) at the top, between the gear and the speed.
    this.warningIcon(ctx, 128, 26, readout.damaged);
    this.texture.needsUpdate = true;
  }

  /** A turn signal arrow pointing left (-1) or right (1), bright green while lit. */
  private arrowIcon(ctx: CanvasRenderingContext2D, x: number, y: number, dir: -1 | 1, on: boolean): void {
    ctx.fillStyle = on ? "#3dff7f" : "#1f3140";
    ctx.beginPath();
    ctx.moveTo(x + dir * 16, y);
    ctx.lineTo(x + dir * 2, y - 13);
    ctx.lineTo(x + dir * 2, y - 6);
    ctx.lineTo(x - dir * 14, y - 6);
    ctx.lineTo(x - dir * 14, y + 6);
    ctx.lineTo(x + dir * 2, y + 6);
    ctx.lineTo(x + dir * 2, y + 13);
    ctx.closePath();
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
    ctx.fillStyle = "#04101a";
    ctx.font = "bold 18px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("!", x, y + 3);
  }

  private headlightIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#3be37a" : "#1f3140";
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x, y, 12, -Math.PI / 2, Math.PI / 2);
    ctx.closePath();
    ctx.fill();
    for (const dy of [-8, 0, 8]) {
      ctx.beginPath();
      ctx.moveTo(x - 6, y + dy);
      ctx.lineTo(x - 22, y + dy + 3);
      ctx.stroke();
    }
  }

  private handbrakeIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#ff4433" : "#1f3140";
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x, y, 15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = "bold 20px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("P", x, y + 1);
  }

  private hornIcon(ctx: CanvasRenderingContext2D, x: number, y: number, on: boolean): void {
    const colour = on ? "#ffc23d" : "#1f3140";
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.moveTo(x - 16, y - 6);
    ctx.lineTo(x - 6, y - 6);
    ctx.lineTo(x + 8, y - 14);
    ctx.lineTo(x + 8, y + 14);
    ctx.lineTo(x - 6, y + 6);
    ctx.lineTo(x - 16, y + 6);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x + 10, y, 10, -0.8, 0.8);
    ctx.stroke();
  }
}
