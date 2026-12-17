import { clampDrive, type DriveInput, PHONE_LINK_PATH, type ServerToHost } from "./protocol";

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
    case "controller-disconnected":
      return { type: "controller-disconnected" };
    case "input":
      return typeof m.steering === "number" &&
        Number.isFinite(m.steering) &&
        typeof m.throttle === "number" &&
        Number.isFinite(m.throttle) &&
        typeof m.brake === "number" &&
        Number.isFinite(m.brake) &&
        typeof m.handbrake === "boolean"
        ? {
            type: "input",
            ...clampDrive({ steering: m.steering, throttle: m.throttle, brake: m.brake, handbrake: m.handbrake }),
          }
        : null;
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
    case "controller-disconnected":
      // The server sends a fresh code straight after; until then, show "connecting".
      return current.kind === "connected" ? { kind: "connecting" } : current;
    case "input":
      return current;
  }
}

/**
 * The game page's connection to the local phone-link server. Reconnects every few seconds
 * if the server is not running, so starting the server later still works.
 */
export class PhoneLink {
  private socket: WebSocket | null = null;
  private state: PhoneLinkState = { kind: "connecting" };
  private retryTimer: number | null = null;
  private closed = false;

  constructor(
    private readonly onChange: (state: PhoneLinkState) => void,
    private readonly onInput: (input: DriveInput) => void = () => undefined,
    private readonly location: { host: string; protocol: string } = window.location,
  ) {}

  get current(): PhoneLinkState {
    return this.state;
  }

  start(): void {
    this.closed = false;
    this.connect();
  }

  stop(): void {
    this.closed = true;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.socket?.close();
    this.socket = null;
  }

  private connect(): void {
    const scheme = this.location.protocol === "https:" ? "wss" : "ws";
    let socket: WebSocket;
    try {
      socket = new WebSocket(`${scheme}://${this.location.host}${PHONE_LINK_PATH}?role=host`);
    } catch {
      this.setState({ kind: "unavailable", reason: "This browser cannot open the phone link." });
      return;
    }
    this.socket = socket;

    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      const message = parseServerToHost(event.data);
      if (!message) return;
      if (message.type === "input") {
        const { type: _type, ...drive } = message;
        this.onInput(drive);
        return;
      }
      this.setState(nextState(this.state, message, Date.now()));
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.socket = null;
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
