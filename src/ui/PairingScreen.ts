import QRCode from "qrcode";
import type { PhoneLinkState } from "../net/PhoneLink";
import "./pairing.css";

export type StartMode = "phone" | "keyboard";

/** "123456" → "123 456", easier to read across a room. */
export function formatCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/** Whole seconds left until `until`, never below zero. */
export function secondsLeft(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / 1000));
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * The phone linking screen shown when the game loads, over the paused game.
 * Shows a QR code for the phone camera, the address and the 6-digit code to type in by hand,
 * a countdown to the next code, and the connection status. The player can always start with
 * the keyboard instead.
 */
export class PairingScreen {
  private readonly root = element("div", { id: "pairing", class: "pairing", role: "dialog", "aria-label": "Link your phone" });
  private readonly qr = element("div", { id: "pairing-qr", class: "pairing__qr", "aria-label": "QR code for the phone" });
  private readonly codeBox = element("div", { class: "pairing__code-box" });
  private readonly code = element("div", { id: "pairing-code", class: "pairing__code" });
  private readonly address = element("span", { id: "pairing-address", class: "pairing__address" });
  private readonly expiry = element("div", { id: "pairing-expiry", class: "pairing__expiry" });
  private readonly steps = element("ol", { class: "pairing__steps" });
  private readonly notice = element("p", { id: "pairing-notice", class: "pairing__notice", role: "alert" });
  private readonly status = element("div", { id: "pairing-status", class: "pairing__status", "aria-live": "polite" });
  private readonly startPhone = element("button", { id: "start-phone", class: "pairing__button pairing__button--primary", type: "button" }, "Start with phone");
  private readonly startKeyboard = element("button", { id: "start-keyboard", class: "pairing__button", type: "button" }, "Play with keyboard");

  private state: PhoneLinkState = { kind: "connecting" };
  private shownQrUrl = "";
  private countdown: number | null = null;
  private visible = true;

  constructor(
    parent: HTMLElement,
    private readonly onStart: (mode: StartMode) => void,
  ) {
    const panel = element("div", { class: "pairing__panel" });
    const title = element("h1", { class: "pairing__title" }, "PROJECT ESCAPE");
    const tagline = element("p", { class: "pairing__tagline" }, "Use your phone as the steering wheel");

    const stepItems = [
      "Connect your phone to the same Wi-Fi as this computer.",
      "Scan the QR code with the phone's camera.",
    ];
    for (const text of stepItems) this.steps.append(element("li", {}, text));
    const typeStep = element("li", {}, "Or open ");
    typeStep.append(this.address, document.createTextNode(" on the phone and type the code:"));
    this.steps.append(typeStep);

    this.codeBox.append(this.code, this.expiry);
    const info = element("div", { class: "pairing__info" });
    info.append(this.steps, this.codeBox);
    const body = element("div", { class: "pairing__body" });
    body.append(this.qr, info);

    const actions = element("div", { class: "pairing__actions" });
    actions.append(this.startPhone, this.startKeyboard);
    const keys = element(
      "p",
      { class: "pairing__keys" },
      "Keyboard: W / S or arrow keys to drive · A / D to steer · Space handbrake · hold C to look around · V chase / cockpit view · Q / E turn signals · X / Z shift up / down (manual) · I engine · H horn · L lights · N night · R reset · Enter to start",
    );

    const tiltNote = element(
      "p",
      { id: "pairing-tilt", class: "pairing__keys" },
      window.location.protocol === "https:"
        ? "Phone steering: TILT (turn the phone like a wheel; tap CENTRE to set straight) or WHEEL (drag). Switch on the phone."
        : "Phone steering: WHEEL (drag) works now. To steer by tilting the phone, run npm run dev:https and open the https address (accept the certificate warning once).",
    );

    this.notice.hidden = true;
    panel.append(title, tagline, this.notice, body, this.status, actions, keys, tiltNote);
    this.root.append(panel);
    parent.append(this.root);

    this.startPhone.addEventListener("click", () => this.start("phone"));
    this.startKeyboard.addEventListener("click", () => this.start("keyboard"));
    window.addEventListener("keydown", this.handleKey);

    this.render();
    this.countdown = window.setInterval(() => this.renderExpiry(), 250);
  }

  /**
   * Show the screen again over the paused game (for example when the phone drops mid-game),
   * with a short note saying why.
   */
  show(notice: string): void {
    this.notice.textContent = notice;
    this.notice.hidden = false;
    if (this.visible) return;
    this.visible = true;
    this.root.classList.remove("pairing--hidden");
    window.addEventListener("keydown", this.handleKey);
    this.countdown = window.setInterval(() => this.renderExpiry(), 250);
    this.render();
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** Show the latest phone-link state. */
  update(state: PhoneLinkState): void {
    this.state = state;
    this.render();
  }

  private readonly handleKey = (event: KeyboardEvent): void => {
    if (!this.visible || event.code !== "Enter" || event.repeat) return;
    event.preventDefault();
    this.start(this.state.kind === "connected" ? "phone" : "keyboard");
  };

  private start(mode: StartMode): void {
    if (!this.visible) return;
    if (mode === "phone" && this.state.kind !== "connected") return;
    this.visible = false;
    this.notice.hidden = true;
    this.root.classList.add("pairing--hidden");
    window.removeEventListener("keydown", this.handleKey);
    if (this.countdown !== null) window.clearInterval(this.countdown);
    this.onStart(mode);
  }

  private render(): void {
    const s = this.state;
    this.root.dataset.state = s.kind;
    this.startPhone.disabled = s.kind !== "connected";

    const showPairing = s.kind === "waiting";
    this.qr.hidden = !showPairing;
    this.codeBox.hidden = !showPairing;
    this.steps.hidden = !(showPairing || s.kind === "connected");

    switch (s.kind) {
      case "connecting":
        this.status.textContent = "Starting the phone link…";
        break;
      case "waiting":
        this.status.textContent = "Waiting for your phone…";
        this.code.textContent = formatCode(s.code);
        this.code.dataset.code = s.code;
        this.address.textContent = s.address.replace(/\/$/, "");
        this.renderQr(s.controllerUrl);
        break;
      case "locked":
        this.status.textContent = "Too many wrong codes. Pairing is locked for a moment.";
        break;
      case "connected":
        this.status.textContent = "Phone connected. Press Start.";
        this.qr.hidden = true;
        this.steps.hidden = true;
        break;
      case "reconnecting":
        this.status.textContent = "Phone reconnecting…";
        break;
      case "unavailable":
        this.status.textContent = s.reason;
        break;
    }
    this.renderExpiry();
  }

  private renderExpiry(): void {
    const s = this.state;
    if (s.kind === "waiting") {
      this.expiry.textContent = `New code in ${secondsLeft(s.expiresAt, Date.now())} s`;
    } else if (s.kind === "locked") {
      this.status.textContent = `Too many wrong codes. Pairing is locked for ${secondsLeft(s.until, Date.now())} s.`;
    }
  }

  private renderQr(url: string): void {
    if (url === this.shownQrUrl) return;
    this.shownQrUrl = url;
    this.qr.dataset.url = url;
    QRCode.toString(url, {
      type: "svg",
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#0b0f14", light: "#ffffff" },
    })
      .then((svg) => {
        // Ignore a late result if the code changed while it was being drawn.
        if (this.shownQrUrl === url) this.qr.innerHTML = svg;
      })
      .catch(() => {
        this.qr.textContent = "QR code unavailable. Type the code instead.";
      });
  }
}
