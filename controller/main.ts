import { INPUT, NEUTRAL_DRIVE, PAIRING, PHONE_LINK_PATH } from "../src/net/protocol";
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
const reconnectingOverlay = byId<HTMLElement>("reconnecting");

let socket: WebSocket | null = null;
let view: ControllerView = { kind: "connecting" };
let pendingCode: string | null = codeFromUrl(window.location.search);
let sendTimer: number | null = null;

// ------------------------------------------------------------------ staying connected

/**
 * Resume token from the server ("paired", then a new one with each "resumed"). Kept in
 * sessionStorage, so it lasts while this tab is open (also across a reload) and no longer.
 * With it, the phone gets its place back after its connection drops, without a new code.
 */
const RESUME_KEY = "escape.resumeToken";
/** Wait before each reconnect attempt: quick at first, then every 4 s. */
const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000];
/** Stop trying a little after the server stops keeping our place. */
const RECONNECT_GIVE_UP_MS = PAIRING.resumeGraceMs + 2000;
/** A connection attempt that has not opened after this long is abandoned and tried again. */
const CONNECT_TIMEOUT_MS = 5000;
/**
 * The game pings the phone every second. If nothing at all arrives for this long while
 * driving, the connection is dead even if the browser has not noticed: reconnect. Generous,
 * because a game tab in the background pings less often.
 */
const SILENCE_MS = 10_000;

function loadToken(): string | null {
  try {
    return window.sessionStorage.getItem(RESUME_KEY);
  } catch {
    return null;
  }
}

function saveToken(token: string | null): void {
  resumeToken = token;
  try {
    if (token === null) window.sessionStorage.removeItem(RESUME_KEY);
    else window.sessionStorage.setItem(RESUME_KEY, token);
  } catch {
    // No storage (private mode): the token still works until the page is reloaded.
  }
}

let resumeToken: string | null = loadToken();
// A code in the address (a fresh QR scan) means a new pairing: forget any old session.
if (pendingCode !== null) saveToken(null);
/** When the connection dropped (performance.now()), or null when not reconnecting. */
let droppedAt: number | null = null;
let reconnectAttempt = 0;
let reconnectTimer: number | null = null;
/** When anything last arrived from the game (WebSocket message or a ping over WebRTC). */
let lastHeard = performance.now();
/** Browser tests only (`dropLink(holdMs)`): no reconnect attempt before this time. */
let reconnectHoldUntil = 0;

// Keep the screen on while driving (Screen Wake Lock). Needs a secure page (the https mode);
// where it is missing or refused, the phone may dim and lock, and then it reconnects.
let wakeLock: WakeLockSentinel | null = null;

function keepScreenOn(): void {
  if (wakeLock !== null || document.visibilityState !== "visible") return;
  if (!("wakeLock" in navigator) || !window.isSecureContext) return;
  navigator.wakeLock
    .request("screen")
    .then((lock) => {
      wakeLock = lock;
      lock.addEventListener("release", () => {
        if (wakeLock === lock) wakeLock = null;
      });
    })
    .catch(() => undefined);
}

function letScreenSleep(): void {
  const lock = wakeLock;
  wakeLock = null;
  void lock?.release().catch(() => undefined);
}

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
  (t) => {
    lastHeard = performance.now();
    peer.send(JSON.stringify({ type: "pong", t }));
  },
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

/**
 * Start or stop sending controls. Sending runs only while paired. `showControls` keeps the
 * controls on screen (released, under the "Reconnecting…" cover) while the phone reconnects.
 */
function setDriving(on: boolean, showControls: boolean = on): void {
  touch.setEnabled(on);
  // Whatever pose the phone is in when the controls appear is straight ahead.
  if (on && controlsPanel.hidden && touch.steerMode === "tilt") tilt.recentre();
  controlsPanel.hidden = !showControls;
  root.hidden = showControls;
  document.body.classList.toggle("is-driving", showControls);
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
  // While reconnecting, the controls stay visible (if they were) under the cover, released.
  setDriving(next.kind === "paired", next.kind === "paired" || (next.kind === "reconnecting" && !controlsPanel.hidden));
  reconnectingOverlay.hidden = next.kind !== "reconnecting";
  if (next.kind === "paired" || next.kind === "reconnecting") keepScreenOn();
  else if (next.kind !== "connecting") letScreenSleep();

  switch (next.kind) {
    case "connecting":
      status.textContent = "Connecting to the game…";
      break;
    case "reconnecting":
      status.textContent = "Reconnecting to the game…";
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

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function connect(): void {
  clearReconnectTimer();
  const old = socket;
  socket = null;
  old?.close();
  if (view.kind !== "reconnecting") show({ kind: "connecting" });
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${window.location.host}${PHONE_LINK_PATH}?role=controller`);
  socket = ws;

  // On a dead network an attempt can hang for a long time: give up on it and try again.
  const openTimer = window.setTimeout(() => {
    if (socket === ws && ws.readyState === WebSocket.CONNECTING) dropSocket();
  }, CONNECT_TIMEOUT_MS);

  ws.addEventListener("open", () => {
    window.clearTimeout(openTimer);
    lastHeard = performance.now();
    if (pendingCode) {
      const code = pendingCode;
      pendingCode = null;
      ws.send(JSON.stringify({ type: "pair", code }));
    } else if (resumeToken !== null) {
      // Ask for our place back (after a drop, or after the page was reloaded mid-game).
      ws.send(JSON.stringify({ type: "resume", token: resumeToken }));
    } else {
      show({ kind: "enter-code", message: "Type the 6-digit code shown on the game screen." });
    }
  });
  ws.addEventListener("message", (event) => {
    if (socket !== ws || typeof event.data !== "string") return;
    lastHeard = performance.now();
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
    if (message.type === "paired" || message.type === "resumed") {
      saveToken(message.token);
      droppedAt = null;
      reconnectAttempt = 0;
    } else if (message.type === "host-left" || (message.type === "refused" && message.reason === "resume")) {
      // The game closed, or stopped waiting for us: the token is useless now.
      saveToken(null);
      droppedAt = null;
    }
    show(viewAfter(message, view));
  });
  ws.addEventListener("close", () => {
    window.clearTimeout(openTimer);
    if (socket !== ws) return;
    socket = null;
    linkLost();
  });
}

/** Abandon the current connection (dead or stuck) without waiting for the browser to notice. */
function dropSocket(): void {
  const ws = socket;
  socket = null;
  ws?.close();
  linkLost();
}

/**
 * The connection to the game closed. If we were driving (or already reconnecting) and hold a
 * resume token, reconnect by ourselves with growing waits until the server's grace period is
 * over; meanwhile the screen says "Reconnecting…" and the controls are released.
 */
function linkLost(): void {
  // Keep a refusal or "game closed" message on screen.
  if (view.kind === "refused" || view.kind === "host-left" || view.kind === "lost") return;
  const wasDriving = view.kind === "paired" || view.kind === "reconnecting";
  if (resumeToken === null || !(wasDriving || droppedAt !== null)) {
    show({ kind: "lost" });
    return;
  }
  const now = performance.now();
  if (droppedAt === null) {
    droppedAt = now;
    reconnectAttempt = 0;
  }
  if (now - droppedAt > RECONNECT_GIVE_UP_MS) {
    saveToken(null);
    droppedAt = null;
    show({ kind: "lost" });
    return;
  }
  if (view.kind !== "reconnecting") show({ kind: "reconnecting" });
  const backoff = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)] ?? 4000;
  const delay = Math.max(backoff, reconnectHoldUntil - now);
  reconnectAttempt += 1;
  clearReconnectTimer();
  reconnectTimer = window.setTimeout(connect, delay);
}

/** The page is visible again or the network is back: do not wait for the next attempt. */
function reconnectNow(): void {
  if (performance.now() < reconnectHoldUntil) return;
  if (view.kind === "reconnecting") {
    if (socket?.readyState === WebSocket.OPEN) return; // Already back; waiting for "resumed".
    reconnectAttempt = 0;
    connect();
    return;
  }
  if (view.kind === "paired" && socket?.readyState !== WebSocket.OPEN) dropSocket();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  // Timers were slowed while hidden: give the game a moment before the silence check.
  lastHeard = performance.now();
  reconnectNow();
  if (view.kind === "paired" || view.kind === "reconnecting") keepScreenOn();
});
window.addEventListener("online", reconnectNow);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) reconnectNow();
});

// A connection can die without closing (Wi-Fi blip, router, sleep). The game pings every
// second, so a long silence while driving means the link is dead: reconnect.
window.setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (view.kind === "paired" && socket !== null && performance.now() - lastHeard > SILENCE_MS) dropSocket();
}, 1000);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  // The tap on Connect counts as a user gesture, which some browsers need for the wake lock.
  keepScreenOn();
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
  droppedAt = null;
  connect();
});

// Any touch on the controls re-asks for the wake lock if the browser dropped it.
controlsPanel.addEventListener("pointerdown", () => keepScreenOn());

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
    /**
     * Close the WebSocket to the game as if the network dropped it; the phone then reconnects
     * and resumes. `holdMs` keeps it from reconnecting that long (like a phone out of Wi-Fi).
     */
    dropLink: (holdMs = 0) => {
      reconnectHoldUntil = performance.now() + holdMs;
      socket?.close();
    },
    view: () => view.kind,
    hasResumeToken: () => resumeToken !== null,
  };
}

// A reload mid-game (or a browser that discarded the tab) comes back with its token: resume.
if (resumeToken !== null && pendingCode === null) {
  droppedAt = performance.now();
  show({ kind: "reconnecting" });
}
connect();
