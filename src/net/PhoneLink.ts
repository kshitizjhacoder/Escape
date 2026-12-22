import { defaultPeerFactory, HostPeer, type PeerFactory } from "./HostPeer";
import {
  clampDrive,
  parseDriveFields,
  type DriveInput,
  type HostToServer,
  INPUT,
  InputSequencer,
  parseSignal,
  PEER,
  PHONE_LINK_PATH,
  type PhoneToGame,
  type ServerToHost,
  type Transport,
} from "./protocol";
import { RateLimiter } from "./RateLimiter";

/** What the linking screen needs to know about the phone link. */
export type PhoneLinkState =
  | { readonly kind: "connecting" }
  | {
      readonly kind: "waiting";
      readonly code: string;
      readonly controllerUrl: string;
      readonly address: string;
      /** When the code expires, on this computer's clock (corrected for server clock difference). */
      readonly expiresAt: number;
    }
  | { readonly kind: "locked"; readonly until: number }
  | { readonly kind: "connected" }
  /** The phone's connection dropped; the server keeps its place while it reconnects. */
  | { readonly kind: "reconnecting" }
  | { readonly kind: "unavailable"; readonly reason: string };

/** Parse a message from the server. Returns null for anything unexpected. */
export function parseServerToHost(raw: string): ServerToHost | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  switch (m.type) {
    case "pairing":
      return typeof m.code === "string" &&
        typeof m.controllerUrl === "string" &&
        typeof m.address === "string" &&
        typeof m.expiresAt === "number" &&
        typeof m.serverTime === "number"
        ? {
            type: "pairing",
            code: m.code,
            controllerUrl: m.controllerUrl,
            address: m.address,
            expiresAt: m.expiresAt,
            serverTime: m.serverTime,
          }
        : null;
    case "locked":
      return typeof m.until === "number" && typeof m.serverTime === "number"
        ? { type: "locked", until: m.until, serverTime: m.serverTime }
        : null;
    case "controller-connected":
      return { type: "controller-connected" };
    case "controller-reconnecting":
      return { type: "controller-reconnecting" };
    case "controller-disconnected":
      return { type: "controller-disconnected" };
    case "signal": {
      const signal = parseSignal(m.signal);
      return signal ? { type: "signal", signal } : null;
    }
    case "pong":
      return typeof m.t === "number" && Number.isFinite(m.t) ? { type: "pong", t: m.t } : null;
    case "input": {
      if (!Number.isSafeInteger(m.seq) || (m.seq as number) < 0) return null;
      const drive = parseDriveFields(m);
      return drive ? { type: "input", seq: m.seq as number, ...drive } : null;
    }
    default:
      return null;
  }
}

/** Turn a server message into the next state. Times are moved onto this computer's clock. */
export function nextState(current: PhoneLinkState, message: ServerToHost, localNow: number): PhoneLinkState {
  switch (message.type) {
    case "pairing":
      return {
        kind: "waiting",
        code: message.code,
        controllerUrl: message.controllerUrl,
        address: message.address,
        expiresAt: localNow + (message.expiresAt - message.serverTime),
      };
    case "locked":
      return { kind: "locked", until: localNow + (message.until - message.serverTime) };
    case "controller-connected":
      return { kind: "connected" };
    case "controller-reconnecting":
      return current.kind === "connected" ? { kind: "reconnecting" } : current;
    case "controller-disconnected":
      // The server sends a fresh code straight after; until then, show "connecting".
      return current.kind === "connected" || current.kind === "reconnecting" ? { kind: "connecting" } : current;
    case "input":
    case "signal":
    case "pong":
      return current;
  }
}

/** Smoothed round-trip delay: follows changes within a few pings without jumping on one slow one. */
export function smoothDelay(previous: number | null, sample: number): number {
  return previous === null ? sample : previous * 0.7 + sample * 0.3;
}

/**
 * The game page's connection to the local phone-link server. Reconnects every few seconds
 * if the server is not running, so starting the server later still works.
 *
 * Once a phone pairs, the phone also opens a direct WebRTC data channel. Driving input can then
 * arrive by either path; each message is used only if it is newer than everything used before.
 * The game pings the phone every second over the path in use, to show the delay.
 */
export class PhoneLink {
  private socket: WebSocket | null = null;
  private state: PhoneLinkState = { kind: "connecting" };
  private retryTimer: number | null = null;
  private pingTimer: number | null = null;
  private closed = false;
  private readonly peer: HostPeer;
  private readonly sequencer = new InputSequencer();
  private readonly channelLimiter = new RateLimiter(INPUT.maxMessagesPerSecond, INPUT.maxMessagesPerSecond, 0);
  private lastInputAt = Number.NEGATIVE_INFINITY;
  private lastInputVia: Transport = "websocket";
  private delay: number | null = null;

  constructor(
    private readonly onChange: (state: PhoneLinkState) => void,
    private readonly onInput: (input: DriveInput) => void = () => undefined,
    private readonly location: { host: string; protocol: string } = window.location,
    createPeer: PeerFactory = defaultPeerFactory,
    /**
     * Dev/tests only: ask the server for a shorter phone grace period (milliseconds). The dev
     * server honours it (clamped to 1–30 s); production servers ignore it.
     */
    private readonly phoneGraceMs: number | null = null,
  ) {
    this.peer = new HostPeer(
      (signal) => this.sendServer({ type: "signal", signal }),
      (message) => this.fromPhone(message, "webrtc"),
      () => undefined,
      createPeer,
    );
  }

  get current(): PhoneLinkState {
    return this.state;
  }

  /** How the latest driving input arrived, or null if no input arrived in the last 1.5 s. */
  transport(now: number): Transport | null {
    return now - this.lastInputAt <= INPUT.neutralTimeoutMs ? this.lastInputVia : null;
  }

  /** Smoothed round-trip delay to the phone in milliseconds, or null before the first answer. */
  get delayMs(): number | null {
    return this.delay;
  }

  /** True while the direct WebRTC data channel to the phone is open. */
  get directOpen(): boolean {
    return this.peer.isOpen;
  }

  start(): void {
    this.closed = false;
    this.connect();
  }

  stop(): void {
    this.closed = true;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.stopPinging();
    this.peer.close();
    this.socket?.close();
    this.socket = null;
  }

  private sendServer(message: HostToServer): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  /** Driving input or a ping answer from the phone, by either path. */
  private fromPhone(message: PhoneToGame | { readonly type: "pong"; readonly t: number }, via: Transport): void {
    const now = performance.now();
    if (message.type === "pong") {
      if (message.t <= now) this.delay = smoothDelay(this.delay, now - message.t);
      return;
    }
    if (via === "webrtc" && !this.channelLimiter.take(now)) return;
    if (!this.sequencer.accept(message.seq)) return;
    this.lastInputAt = now;
    this.lastInputVia = via;
    const { type: _type, seq: _seq, ...drive } = message;
    this.onInput(clampDrive(drive));
  }

  private startPinging(): void {
    if (this.pingTimer !== null) return;
    this.pingTimer = window.setInterval(() => {
      const ping = { type: "ping", t: performance.now() } as const;
      if (!this.peer.send(ping)) this.sendServer(ping);
    }, PEER.pingIntervalMs);
  }

  private stopPinging(): void {
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  /** The phone left (or the server connection dropped): forget its link and measurements. */
  private forgetPhone(): void {
    this.stopPinging();
    this.peer.close();
    this.sequencer.reset();
    this.delay = null;
    this.lastInputAt = Number.NEGATIVE_INFINITY;
  }

  private connect(): void {
    const scheme = this.location.protocol === "https:" ? "wss" : "ws";
    let socket: WebSocket;
    try {
      const grace = this.phoneGraceMs === null ? "" : `&grace=${Math.round(this.phoneGraceMs)}`;
      socket = new WebSocket(`${scheme}://${this.location.host}${PHONE_LINK_PATH}?role=host${grace}`);
    } catch {
      this.setState({ kind: "unavailable", reason: "This browser cannot open the phone link." });
      return;
    }
    this.socket = socket;

    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      const message = parseServerToHost(event.data);
      if (!message) return;
      if (message.type === "input" || message.type === "pong") {
        this.fromPhone(message, "websocket");
        return;
      }
      if (message.type === "signal") {
        this.peer.handleSignal(message.signal);
        return;
      }
      if (message.type === "controller-connected") {
        this.forgetPhone();
        this.startPinging();
      } else if (message.type === "controller-disconnected" || message.type === "controller-reconnecting") {
        // While the phone reconnects its old direct link is useless; it opens a new one when back.
        this.forgetPhone();
      }
      this.setState(nextState(this.state, message, Date.now()));
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.forgetPhone();
      if (this.closed) return;
      this.setState({
        kind: "unavailable",
        reason: "The phone link is not running. You can still play with the keyboard. Retrying…",
      });
      this.retryTimer = window.setTimeout(() => this.connect(), 3000);
    });
  }

  private setState(state: PhoneLinkState): void {
    this.state = state;
    this.onChange(state);
  }
}
