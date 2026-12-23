import type { ChasePhase } from "../game/ChaseLevels";

export interface ChaseHudView {
  readonly phase: ChasePhase;
  readonly level: number;
  /** Police cars on this level; right after an escape, that is the next chase. */
  readonly police: number;
  readonly cooldownLeft: number;
  readonly cooldownFraction: number;
  readonly bustedBy: "wreck" | "fuel" | null;
  /** The nearest working police car: metres away, and radians clockwise from straight ahead. */
  readonly nearest: { distance: number; bearing: number } | null;
}

/** The police box flashes red and blue closer than this, in metres. */
const CLOSE = 25;

// Top centre: the police box. Under the input chip on the right: the level. The cool-down and the
// banner share the place under #engine-notice (top 22%), as they are never shown together.
const STYLE = `
#police-box, #chase-level, #chase-cooldown, #chase-banner {
  position: fixed;
  color: #fff;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
}
#police-box[hidden], #chase-level[hidden], #chase-cooldown[hidden], #chase-banner[hidden] {
  display: none;
}
#police-box, #chase-cooldown, #chase-banner {
  left: 50%;
  transform: translateX(-50%);
}
/* Nearest police car during a chase: distance, and an arrow pointing at it. */
/* A drawn arrow, long and notched: an even-sided triangle looks the same at three angles. */
#police-arrow {
  width: 13px;
  height: 20px;
  background: #fff;
  clip-path: polygon(50% 0, 100% 100%, 50% 74%, 0 100%);
}
#police-box {
  top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  background: rgba(20, 60, 160, 0.75);
  padding: 5px 14px;
  border-radius: 6px;
  font-size: 15px;
  letter-spacing: 0.06em;
}
#police-box[data-close="true"] {
  animation: police-flash 0.7s steps(1) infinite;
}
@keyframes police-flash {
  0% { background: rgba(200, 25, 35, 0.85); }
  50% { background: rgba(20, 60, 190, 0.85); }
}
#chase-level {
  top: 42px;
  right: 8px;
  color: #e8edf2;
  background: rgba(0, 0, 0, 0.5);
  padding: 4px 10px;
  border-radius: 4px;
  font-size: 13px;
  letter-spacing: 0.04em;
}
/* Out of sight: how long to stay hidden, with a bar that fills up. */
#chase-cooldown {
  top: calc(22% + 44px);
  width: 180px;
  box-sizing: border-box;
  text-align: center;
  background: rgba(0, 0, 0, 0.6);
  border: 1px solid rgba(46, 204, 113, 0.6);
  padding: 5px 12px 8px;
  border-radius: 6px;
  font-size: 15px;
  letter-spacing: 0.06em;
}
#chase-cooldown-track {
  margin-top: 5px;
  height: 6px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.15);
  overflow: hidden;
}
#chase-cooldown-bar {
  height: 100%;
  width: 0;
  background: #2ecc71;
}
/* Escaped or busted. */
#chase-banner {
  top: calc(22% + 44px);
  text-align: center;
  background: rgba(0, 0, 0, 0.7);
  border: 2px solid #2ecc71;
  padding: 8px 24px 10px;
  border-radius: 8px;
  animation: chase-banner-in 0.25s ease-out;
}
#chase-banner[data-kind="busted"] {
  border-color: #e74c3c;
}
#chase-banner-title {
  font-size: 26px;
  letter-spacing: 0.06em;
}
#chase-banner-detail {
  margin-top: 2px;
  color: #e8edf2;
  font-size: 15px;
  font-weight: 600;
}
@keyframes chase-banner-in {
  from { opacity: 0; transform: translateX(-50%) scale(0.85); }
}
@media (prefers-reduced-motion: reduce) {
  #police-box[data-close="true"] {
    animation: none;
    background: rgba(200, 25, 35, 0.85);
  }
  #chase-banner {
    animation: none;
  }
}
`;

function element(tag: "div" | "span", id: string, text = ""): HTMLElement {
  const node = document.createElement(tag);
  node.id = id;
  node.textContent = text;
  return node;
}

/**
 * The chase on screen: the nearest police car, the level, the cool-down, and a banner when the
 * player escapes or is busted. Builds its own elements and style.
 */
export class ChaseHud {
  private readonly policeBox = element("div", "police-box");
  private readonly policeArrow = element("span", "police-arrow", "");
  private readonly policeDistance = element("span", "police-distance", "POLICE");
  private readonly level = element("div", "chase-level");
  private readonly cooldown = element("div", "chase-cooldown");
  private readonly cooldownText = element("div", "chase-cooldown-text");
  private readonly cooldownBar = element("div", "chase-cooldown-bar");
  private readonly banner = element("div", "chase-banner");
  private readonly bannerTitle = element("div", "chase-banner-title");
  private readonly bannerDetail = element("div", "chase-banner-detail");
  /** What each part shows now, so the page is only touched when that changes. */
  private readonly shown = new Map<string, string>();

  constructor(parent: HTMLElement) {
    const style = document.createElement("style");
    style.textContent = STYLE;
    document.head.append(style);

    this.policeBox.append(this.policeArrow, this.policeDistance);
    const track = element("div", "chase-cooldown-track");
    track.append(this.cooldownBar);
    this.cooldown.append(this.cooldownText, track);
    this.banner.setAttribute("role", "status");
    this.banner.append(this.bannerTitle, this.bannerDetail);
    for (const box of [this.policeBox, this.level, this.cooldown, this.banner]) {
      box.hidden = true;
      parent.append(box);
    }
  }

  /** Show the latest state. Cheap to call every frame. */
  update(started: boolean, view: ChaseHudView): void {
    const chased = view.phase === "chase" || view.phase === "cooldown";
    const nearest = started && chased ? view.nearest : null;
    this.show(this.policeBox, nearest !== null);
    if (nearest) {
      this.change("close", String(nearest.distance < CLOSE), (v) => (this.policeBox.dataset.close = v));
      this.text(this.policeDistance, `POLICE ${Math.round(nearest.distance)} m`);
      this.change("arrow", nearest.bearing.toFixed(2), (v) => (this.policeArrow.style.transform = `rotate(${v}rad)`));
    }

    this.show(this.level, started);
    if (started) this.text(this.level, `LEVEL ${view.level} · ${view.police} POLICE`);

    const cooling = started && view.phase === "cooldown";
    this.show(this.cooldown, cooling);
    if (cooling) {
      this.text(this.cooldownText, `COOL DOWN ${Math.ceil(view.cooldownLeft)} s`);
      this.change("bar", `${(view.cooldownFraction * 100).toFixed(1)}%`, (v) => (this.cooldownBar.style.width = v));
    }

    const escaped = view.phase === "escaped";
    const over = started && (escaped || view.phase === "busted");
    // Shown before its text changes: a screen reader only reads out changes to a visible status.
    this.show(this.banner, over);
    if (over) {
      this.change("kind", view.phase, (v) => (this.banner.dataset.kind = v));
      this.text(this.bannerTitle, escaped ? `ESCAPED! LEVEL ${view.level}` : "BUSTED · press R");
      this.text(
        this.bannerDetail,
        escaped
          ? `${view.police} police cars next`
          : view.bustedBy === "fuel" ? "Out of fuel" : view.bustedBy === "wreck" ? "Car wrecked" : "",
      );
    }
  }

  private show(node: HTMLElement, visible: boolean): void {
    this.change(`${node.id} visible`, String(visible), () => (node.hidden = !visible));
  }

  private text(node: HTMLElement, text: string): void {
    this.change(`${node.id} text`, text, () => (node.textContent = text));
  }

  private change(part: string, value: string, write: (value: string) => void): void {
    if (this.shown.get(part) === value) return;
    this.shown.set(part, value);
    write(value);
  }
}
