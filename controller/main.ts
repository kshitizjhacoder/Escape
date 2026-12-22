import { INPUT, NEUTRAL_DRIVE, PHONE_LINK_PATH } from "../src/net/protocol";
import "./controller.css";
import { InputSender } from "./controls";
import { codeFromUrl, type ControllerView, parseServerToController, viewAfter } from "./pairingClient";
import { PhonePeer } from "./PhonePeer";
import { TiltSteering } from "./TiltSteering";
import { type SteerMode, TouchControls } from "./TouchControls";

/**
 * Phone controller page: pairs with the game, then shows the driving controls
 * (steering by tilting the phone or dragging the wheel, gas, brake, handbrake) and sends
 * them to the game.
 */

function byId<T extends Element>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id} in controller.html`);
  return node as unknown as T;
}

const root = byId<HTMLElement>("controller");
const status = byId<HTMLElement>("controller-status");
const form = byId<HTMLFormElement>("code-form");
const input = byId<HTMLInputElement>("code-input");
const retry = byId<HTMLButtonElement>("retry");
const controlsPanel = byId<HTMLElement>("controls");
const linkText = byId<HTMLElement>("link-text");
const fullscreen = byId<HTMLButtonElement>("fullscreen");
const modeWheel = byId<HTMLButtonElement>("mode-wheel");
const modeTilt = byId<HTMLButtonElement>("mode-tilt");
const tiltCentre = byId<HTMLButtonElement>("tilt-centre");
const steerHint = byId<HTMLElement>("steer-hint");
const steerMessage = byId<HTMLElement>("steer-message");
const tiltMeter = byId<HTMLElement>("tilt-meter");
const tiltMeterFill = byId<HTMLElement>("tilt-meter-fill");

let socket: WebSocket | null = null;
let view: ControllerView = { kind: "connecting" };
let pendingCode: string | null = codeFromUrl(window.location.search);
let sendTimer: number | null = null;

// Remove the code from the address bar: a code works once, and reloading the page with a used
// code would count as a wrong attempt.
if (window.location.search) {
  window.history.replaceState(null, "", window.location.pathname);
}

function sendServer(message: unknown): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

/** Show which way the controls travel. */
function showLink(): void {
  linkText.textContent = peer.isOpen ? "Connected · direct (WebRTC)" : "Connected · through the laptop (WebSocket)";
  controlsPanel.dataset.transport = peer.isOpen ? "webrtc" : "websocket";
}

// Direct WebRTC link to the game. Controls use it when it is open, and the WebSocket otherwise.
const peer = new PhonePeer(
  (signal) => sendServer({ type: "signal", signal }),
  (open) => {
    // The data channel drops lost messages, so send the full controls on every tick there.
    sender.everyTick = open;
    showLink();
  },
  (t) => peer.send(JSON.stringify({ type: "pong", t })),
);

const sender = new InputSender(
  (message) => {
    const text = JSON.stringify(message);
    if (!peer.send(text)) sendServer(message);
  },
  () => performance.now(),
);

const touch = new TouchControls(
  {
    steerPad: byId<HTMLElement>("steer-pad"),
    wheel: byId<SVGElement>("steer-wheel"),
    gas: byId<HTMLElement>("pedal-gas"),
    brake: byId<HTMLElement>("pedal-brake"),
    handbrake: byId<HTMLElement>("btn-handbrake"),
    horn: byId<HTMLElement>("btn-horn"),
    lights: byId<HTMLElement>("btn-lights"),
    engine: byId<HTMLElement>("btn-engine"),
    signalLeft: byId<HTMLElement>("btn-signal-left"),
    signalRight: byId<HTMLElement>("btn-signal-right"),
    shiftUp: byId<HTMLElement>("btn-shift-up"),
    shiftDown: byId<HTMLElement>("btn-shift-down"),
  },
  (state) => sender.update(state),
);

// ------------------------------------------------------------------ steering mode (WHEEL / TILT)

const STEER_MODE_KEY = "escape.steerMode";
/** How long to wait for the first tilt reading after TILT is chosen before giving up. */
const TILT_WAIT_MS = 2500;
const TILT_HTTPS_MESSAGE = "Tilt needs the https mode: run npm run dev:https on the computer and open the https address.";

function storedSteerMode(): SteerMode | null {
  try {
    const value = window.localStorage.getItem(STEER_MODE_KEY);
    return value === "wheel" || value === "tilt" ? value : null;
  } catch {
    return null;
  }
}

function storeSteerMode(mode: SteerMode): void {
  try {
    window.localStorage.setItem(STEER_MODE_KEY, mode);
  } catch {
    // Private mode without storage: the choice lasts until the page is closed.
  }
}

function showSteerMessage(text: string | null): void {
  steerMessage.textContent = text ?? "";
  steerMessage.hidden = text === null;
}

/**
 * Tilt is the default when the phone reports tilt readings without asking (Android on https),
 * unless the player chose WHEEL before. On iOS a tap on TILT is needed to allow the sensors.
 */
let autoTilt = storedSteerMode() !== "wheel" && TiltSteering.support() === "ok";
let tiltWait: number | null = null;

/** The TILT steer bar: half the bar is full lock to that side. */
function showTiltMeter(steering: number): void {
  const half = Math.min(1, Math.abs(steering)) * 50;
  tiltMeterFill.style.width = `${half}%`;
  tiltMeterFill.style.left = steering < 0 ? `${50 - half}%` : "50%";
}

const tilt = new TiltSteering(
  (steering) => {
    touch.setTiltSteering(steering);
    showTiltMeter(steering);
  },
  () => {
    if (tiltWait !== null) {
      window.clearTimeout(tiltWait);
      tiltWait = null;
    }
    if (autoTilt && touch.steerMode === "wheel") {
      autoTilt = false;
      applySteerMode("tilt");
      tilt.recentre();
    }
  },
);

function applySteerMode(mode: SteerMode): void {
  touch.setSteerMode(mode);
  tilt.setActive(mode === "tilt");
  modeWheel.setAttribute("aria-pressed", String(mode === "wheel"));
  modeTilt.setAttribute("aria-pressed", String(mode === "tilt"));
  tiltCentre.hidden = mode !== "tilt";
  tiltMeter.hidden = mode !== "tilt";
  showTiltMeter(0);
  steerHint.textContent = mode === "tilt" ? "Turn the phone like a wheel · CENTRE sets straight" : "Drag left / right to steer";
  controlsPanel.dataset.steer = mode;
}

function useWheel(message: string | null): void {
  if (tiltWait !== null) window.clearTimeout(tiltWait);
  tiltWait = null;
  applySteerMode("wheel");
  showSteerMessage(message);
}

/** TILT tapped: check the sensors can work here, ask for them (iOS), then steer by tilt. */
function chooseTilt(): void {
  autoTilt = false;
  const support = TiltSteering.support();
  if (support !== "ok") {
    useWheel(support === "insecure" ? TILT_HTTPS_MESSAGE : "This browser has no tilt sensor. Using the wheel.");
    return;
  }
  // Ask straight away, inside the tap (iOS refuses the request after an await).
  void tilt.requestPermission().then((allowed) => {
    if (!allowed) {
      useWheel("Tilt was not allowed. Close and reopen the page, then tap TILT and choose Allow.");
      return;
    }
    tilt.listen();
    storeSteerMode("tilt");
    showSteerMessage(null);
    applySteerMode("tilt");
    tilt.recentre();
    if (!tilt.hasReading && tiltWait === null) {
      tiltWait = window.setTimeout(() => {
        tiltWait = null;
        if (!tilt.hasReading) useWheel("No tilt readings from this phone. Using the wheel.");
      }, TILT_WAIT_MS);
    }
  });
}

modeTilt.addEventListener("click", chooseTilt);
modeWheel.addEventListener("click", () => {
  autoTilt = false;
  storeSteerMode("wheel");
  useWheel(null);
});
tiltCentre.addEventListener("click", () => {
  tilt.recentre();
  if ("vibrate" in navigator) navigator.vibrate(20);
});

applySteerMode("wheel");
// TILT was chosen before but this page cannot read the sensors (plain http): say why it is WHEEL.
if (storedSteerMode() === "tilt" && TiltSteering.support() === "insecure") showSteerMessage(TILT_HTTPS_MESSAGE);
// Android and desktop browsers give readings without asking: listen now, and switch to tilt on
// the first real reading. iOS must ask first (on a tap), so it waits for TILT or Connect.
if (autoTilt && !TiltSteering.needsPermission()) tilt.listen();

/** Start or stop sending controls. Sending runs only while paired. */
function setDriving(on: boolean): void {
  touch.setEnabled(on);
  // Whatever pose the phone is in when the controls appear is straight ahead.
  if (on && touch.steerMode === "tilt") tilt.recentre();
  controlsPanel.hidden = !on;
  root.hidden = on;
  document.body.classList.toggle("is-driving", on);
  if (on && sendTimer === null) {
    sender.update(NEUTRAL_DRIVE);
    sender.tick();
    sendTimer = window.setInterval(() => sender.tick(), INPUT.sendIntervalMs);
    peer.start();
  } else if (!on && sendTimer !== null) {
    window.clearInterval(sendTimer);
    sendTimer = null;
    peer.close();
  }
}

function show(next: ControllerView): void {
  view = next;
  root.dataset.state = next.kind;
  form.hidden = next.kind !== "enter-code";
  retry.hidden = !(next.kind === "refused" || next.kind === "host-left" || next.kind === "lost");
  setDriving(next.kind === "paired");

  switch (next.kind) {
    case "connecting":
      status.textContent = "Connecting to the game…";
      break;
    case "enter-code":
      status.textContent = next.message;
      input.value = "";
      input.focus();
      break;
    case "paired":
      status.textContent = "Connected.";
      showLink();
      if ("vibrate" in navigator) navigator.vibrate(60);
      break;
    case "refused":
      status.textContent = next.message;
      break;
    case "host-left":
      status.textContent = "The game was closed. Open the game again, then press Try again.";
      break;
    case "lost":
      status.textContent = "Lost the connection to the game. Check the Wi-Fi, then press Try again.";
      break;
  }
}

function sendPair(code: string): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "pair", code }));
    show({ kind: "connecting" });
  } else {
    pendingCode = code;
    connect();
  }
}

function connect(): void {
  socket?.close();
  show({ kind: "connecting" });
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${window.location.host}${PHONE_LINK_PATH}?role=controller`);
  socket = ws;

  ws.addEventListener("open", () => {
    if (pendingCode) {
      const code = pendingCode;
      pendingCode = null;
      ws.send(JSON.stringify({ type: "pair", code }));
    } else {
      show({ kind: "enter-code", message: "Type the 6-digit code shown on the game screen." });
    }
  });
  ws.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return;
    const message = parseServerToController(event.data);
    if (!message) return;
    if (message.type === "signal") {
      peer.handleSignal(message.signal);
      return;
    }
    if (message.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", t: message.t }));
      return;
    }
    show(viewAfter(message, view));
  });
  ws.addEventListener("close", () => {
    if (socket !== ws) return;
    socket = null;
    // Keep a refusal or "game closed" message on screen; otherwise report a lost connection.
    if (view.kind === "connecting" || view.kind === "paired" || view.kind === "enter-code") {
      show({ kind: "lost" });
    }
  });
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  // On iOS the tap on Connect can also allow the tilt sensors, so tilt is ready when paired.
  if (autoTilt && TiltSteering.needsPermission()) {
    void tilt.requestPermission().then((allowed) => {
      if (allowed) tilt.listen();
    });
  }
  const code = input.value.trim();
  if (!/^\d{6}$/.test(code)) {
    show({ kind: "enter-code", message: "The code has 6 digits. Check the game screen." });
    return;
  }
  sendPair(code);
});

input.addEventListener("input", () => {
  input.value = input.value.replace(/\D/g, "").slice(0, 6);
});

retry.addEventListener("click", () => {
  pendingCode = null;
  connect();
});

// Full screen hides the browser bars; on Android it also allows locking to landscape.
fullscreen.addEventListener("click", () => {
  const el = document.documentElement;
  if (document.fullscreenElement) {
    void document.exitFullscreen();
    return;
  }
  el.requestFullscreen?.()
    .then(() => {
      const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      return orientation.lock?.("landscape");
    })
    .catch(() => undefined);
});

// Development-only hooks for the browser tests.
if (import.meta.env.DEV) {
  (window as unknown as { __ESCAPE_PHONE__: unknown }).__ESCAPE_PHONE__ = {
    transport: () => (peer.isOpen ? "webrtc" : "websocket"),
    steerMode: () => touch.steerMode,
    closeDirectLink: () => peer.close(),
  };
}

connect();
