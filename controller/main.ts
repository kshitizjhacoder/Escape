import { INPUT, NEUTRAL_DRIVE, PHONE_LINK_PATH } from "../src/net/protocol";
import "./controller.css";
import { InputSender } from "./controls";
import { codeFromUrl, type ControllerView, parseServerToController, viewAfter } from "./pairingClient";
import { PhonePeer } from "./PhonePeer";
import { TouchControls } from "./TouchControls";

/**
 * Phone controller page: pairs with the game, then shows the driving controls
 * (drag-to-steer wheel, gas, brake, handbrake) and sends them to the game.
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
  },
  (state) => sender.update(state),
);

/** Start or stop sending controls. Sending runs only while paired. */
function setDriving(on: boolean): void {
  touch.setEnabled(on);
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
    closeDirectLink: () => peer.close(),
  };
}

connect();
