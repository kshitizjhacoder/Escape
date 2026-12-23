import { canDraw } from "../vehicle/DashTextures";
import { type MapFrame, MapPainter, type MapPolice, type MapTraffic } from "../vehicle/MapScreen";

/**
 * The minimap in the bottom-left corner for the third-person view, where the dashboard and its
 * map screen are not visible: the same street map with the police and the traffic on it, and the gear and speed
 * underneath. It builds its own elements and styles.
 * Without a browser it has no elements and draws nothing.
 */

/** What the minimap shows. */
export interface MiniMapView {
  /** The player's car: world metres and physics heading. */
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  /** The gear as the dashboard shows it: "R", "N" or "1" to "5". */
  readonly gear: string;
  /** Manual gearbox. */
  readonly manual: boolean;
  readonly kmh: number;
  readonly police: readonly MapPolice[];
  /** Civilian cars, drawn as small dots. */
  readonly traffic?: readonly MapTraffic[];
}

/** Map size in CSS pixels, and the smaller one for windows under these sizes. */
const WIDTH = 220;
const SMALL_WIDTH = 160;
const SMALL_WINDOW_WIDTH = 720;
const SMALL_WINDOW_HEIGHT = 500;
/** Height as a share of the width, and how far down the player's car sits. */
const ASPECT = 0.8;
const CAR_DOWN = 0.62;
/** The map's width in metres; the same at both sizes. */
const METRES_ACROSS = 260;
/** Canvas pixels per CSS pixel are capped here: more cannot be seen. */
const MAX_RATIO = 3;

const STYLE = `
#minimap {
  position: fixed;
  left: 8px;
  bottom: 8px;
  overflow: hidden;
  color: #e8edf2;
  font-family: system-ui, sans-serif;
  background: rgba(0, 0, 0, 0.6);
  border-radius: 6px;
  pointer-events: none;
}
#minimap[hidden] {
  display: none;
}
#minimap canvas {
  display: block;
}
#minimap-readout {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 3px 10px 4px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
#minimap-gear {
  color: #ffb13d;
  font-size: 22px;
  line-height: 1.2;
}
#minimap-gear[data-gear="R"] {
  color: #ff6a3d;
}
#minimap-speed {
  font-size: 16px;
}
`;

/** Gear with the gearbox mode the dashboard shows beside it: "A3", "M3"; "R" and "N" stand alone. */
function gearText(gear: string, manual: boolean): string {
  if (gear === "R" || gear === "N") return gear;
  return `${manual ? "M" : "A"}${gear}`;
}

function frameFor(width: number, ratio: number): MapFrame {
  const height = Math.round(width * ASPECT);
  return {
    width,
    height,
    carX: width / 2,
    carY: Math.round(height * CAR_DOWN),
    scale: width / METRES_ACROSS,
    mark: 1,
    ratio,
  };
}

interface Elements {
  readonly root: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D | null;
  readonly gear: HTMLElement;
  readonly speed: HTMLElement;
}

function build(parent: HTMLElement): Elements {
  const root = document.createElement("div");
  root.id = "minimap";
  const style = document.createElement("style");
  style.textContent = STYLE;
  const canvas = document.createElement("canvas");
  const readout = document.createElement("div");
  readout.id = "minimap-readout";
  const gear = document.createElement("span");
  gear.id = "minimap-gear";
  const speed = document.createElement("span");
  speed.id = "minimap-speed";
  readout.append(gear, speed);
  root.append(style, canvas, readout);
  parent.append(root);
  return { root, canvas, ctx: canvas.getContext("2d"), gear, speed };
}

export class MiniMap {
  private readonly elements: Elements | null;
  private readonly painter: MapPainter;
  private shown = true;
  /** The window changed size: fit the canvas before the next draw. */
  private stale = true;
  private ratio = 1;

  /** Adds the minimap to `parent`. `seed` is the city seed, as for the dashboard's map. */
  constructor(parent: HTMLElement, seed: number) {
    this.painter = new MapPainter(seed, frameFor(WIDTH, 1));
    this.elements = canDraw() ? build(parent) : null;
    if (this.elements) {
      window.addEventListener("resize", () => {
        this.stale = true;
      });
    }
  }

  /** Show it (third person) or hide it (cockpit, which has its own map). Nothing is drawn while hidden. */
  set visible(on: boolean) {
    if (on === this.shown) return;
    this.shown = on;
    this.stale = true;
    if (this.elements) this.elements.root.hidden = !on;
  }

  /** Police cars drawn now, counting the arrows on the edge and wrecks on the map; 0 while hidden. */
  get policeShown(): number {
    return this.shown ? this.painter.policeShown : 0;
  }

  /** Update the readout, and redraw the map if something on it changed. `now` is in ms. Call once per frame. */
  update(now: number, view: MiniMapView): void {
    const el = this.elements;
    if (!el || !this.shown) return;
    setText(el.gear, gearText(view.gear, view.manual));
    if (el.gear.dataset["gear"] !== view.gear) el.gear.dataset["gear"] = view.gear;
    setText(el.speed, `${Math.round(view.kmh)} km/h`);
    if (!el.ctx) return;
    // Moving the window to another screen can change the pixel ratio without a resize event.
    if (this.stale || window.devicePixelRatio !== this.ratio) this.fit(el.canvas);
    this.painter.paint(el.ctx, view.x, view.z, view.heading, now, view.police, view.traffic);
  }

  /** Size the canvas for the window and the screen's pixel ratio. */
  private fit(canvas: HTMLCanvasElement): void {
    this.stale = false;
    this.ratio = window.devicePixelRatio;
    const small = window.innerWidth < SMALL_WINDOW_WIDTH || window.innerHeight < SMALL_WINDOW_HEIGHT;
    const frame = frameFor(small ? SMALL_WIDTH : WIDTH, Math.min(Math.max(this.ratio, 1), MAX_RATIO));
    canvas.width = Math.round(frame.width * frame.ratio);
    canvas.height = Math.round(frame.height * frame.ratio);
    canvas.style.width = `${frame.width}px`;
    canvas.style.height = `${frame.height}px`;
    this.painter.setFrame(frame);
  }
}

/** Write text only when it changed, so an unchanged readout costs no layout. */
function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}
