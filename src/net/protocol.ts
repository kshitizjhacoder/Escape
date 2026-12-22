import { type Indicator, INDICATORS } from "../vehicle/TurnSignal";
/**
 * Messages between the game page (host), the phone (controller) and the local server.
 * Shared by all three, so a change here is checked everywhere by the type checker.
 *
 * Connections use one WebSocket path. The role is chosen with `?role=host` or
 * `?role=controller`. Only the game running on this computer may be a host.
 *
 * After pairing, the phone also opens a direct WebRTC data channel to the game. The server
 * only passes the setup messages ("signals") between the paired phone and its game. Driving
 * input then goes over the data channel, and falls back to the WebSocket if it is not open.
 */

/** WebSocket path on the local server. */
export const PHONE_LINK_PATH = "/escape-ws";

/** Controller page path, relative to the game's address. */
export const CONTROLLER_PAGE = "controller.html";

/** Pairing rules (design doc, Section 3.4). */
export const PAIRING = {
  /** A pairing code is valid this long, in milliseconds. A new one is issued after that. */
  codeLifetimeMs: 60_000,
  /** Wrong codes allowed before pairing is locked. */
  maxWrongAttempts: 5,
  /** How long pairing stays locked after too many wrong codes, in milliseconds. */
  lockoutMs: 60_000,
  /** Largest message accepted from a phone or game page, in bytes (WebRTC setup messages are the largest). */
  maxMessageBytes: 8192,
  /**
   * When a paired phone's connection drops, the server keeps its place in the game this long, in
   * milliseconds, so the phone can come back with its resume token (screen lock, app switch, a
   * Wi-Fi blip). Only after this is the phone treated as gone and a new code shown.
   */
  resumeGraceMs: 30_000,
  /** Shortest grace a dev/test game page may ask for with `?phoneGraceMs=` (dev server only). */
  minResumeGraceMs: 1000,
} as const;

/** Resume tokens are 24 random bytes written as 48 hex characters (192 bits). */
const RESUME_TOKEN_PATTERN = /^[0-9a-f]{48}$/;

/** True for a well-formed resume token. */
export function isResumeToken(value: unknown): value is string {
  return typeof value === "string" && RESUME_TOKEN_PATTERN.test(value);
}

/** Driving input timing (design doc, Section 2.7). */
export const INPUT = {
  /** The phone checks its controls this often and sends any change, in milliseconds (30 per second). */
  sendIntervalMs: 33,
  /** The phone sends its controls at least this often even when nothing changed (heartbeat). */
  heartbeatMs: 500,
  /** The game treats the phone as gone (car to neutral) after this long without a message. */
  neutralTimeoutMs: 1500,
  /** Most messages per second the server accepts from one phone. Extra messages are dropped. */
  maxMessagesPerSecond: 60,
} as const;

/** WebRTC data channel settings. */
export const PEER = {
  channelLabel: "drive",
  /** Keep using the WebSocket if the data channel is not open this long after pairing. */
  connectTimeoutMs: 6000,
  /** The game measures the delay to the phone this often, in milliseconds. */
  pingIntervalMs: 1000,
  /** Largest WebRTC setup text accepted, in characters. */
  maxSdpChars: 6000,
  maxCandidateChars: 512,
} as const;

/** How driving input reaches the game: direct (WebRTC) or through the local server (WebSocket). */
export type Transport = "webrtc" | "websocket";

/** WebRTC connection setup, passed between the paired phone and its game through the server. */
export type Signal =
  | { readonly kind: "offer" | "answer"; readonly sdp: string }
  | {
      readonly kind: "candidate";
      readonly candidate: string;
      readonly sdpMid: string | null;
      readonly sdpMLineIndex: number | null;
    };

/**
 * The phone's controls. Steering -1 (full left) to 1 (full right); throttle and brake 0 to 1.
 * `horn`, `lights` and `engine` are buttons, true while held; the game switches the headlights
 * each time the lights button goes down, and the ignition each time the engine button goes down.
 * `indicator` is the phone's turn signal ("off", "left" or "right"); the phone runs the signal
 * itself and sends its state.
 * `shiftUp` and `shiftDown` are the gear buttons, true while held; the game shifts once each
 * time one goes down. `manual` is true while the phone is in tilt mode, meaning the player
 * wants the manual gearbox.
 */
export interface DriveInput {
  readonly steering: number;
  readonly throttle: number;
  readonly brake: number;
  readonly handbrake: boolean;
  readonly horn: boolean;
  readonly lights: boolean;
  readonly engine: boolean;
  readonly indicator: Indicator;
  readonly shiftUp: boolean;
  readonly shiftDown: boolean;
  readonly manual: boolean;
}

export const NEUTRAL_DRIVE: DriveInput = {
  steering: 0,
  throttle: 0,
  brake: 0,
  handbrake: false,
  horn: false,
  lights: false,
  engine: false,
  indicator: "off",
  shiftUp: false,
  shiftDown: false,
  manual: false,
};

/** Shown on the phone when it is refused because it is on another network. */
export const WIFI_REFUSAL_MESSAGE =
  "Phone is not on the same Wi-Fi as this computer. " +
  "Connect the phone to the same Wi-Fi network (not mobile data). " +
  "Guest Wi-Fi, VPNs and networks that keep devices apart can also cause this.";

export type Role = "host" | "controller";

// ------------------------------------------------------------------ server → game page

export type ServerToHost =
  | {
      readonly type: "pairing";
      /** The 6-digit code to show. */
      readonly code: string;
      /** Full controller address for the QR code, including the code. */
      readonly controllerUrl: string;
      /** Controller address without the code, for typing in by hand. */
      readonly address: string;
      /** When the code stops working, in milliseconds since 1970 (server clock). */
      readonly expiresAt: number;
      /** Server clock when this message was sent, so the page can correct for clock differences. */
      readonly serverTime: number;
    }
  | { readonly type: "locked"; readonly until: number; readonly serverTime: number }
  | { readonly type: "controller-connected" }
  /**
   * The phone's connection dropped, but its place is kept for the grace period
   * (PAIRING.resumeGraceMs) while it reconnects. Followed by "controller-connected" when it is
   * back, or "controller-disconnected" (and a new code) when the grace period runs out.
   */
  | { readonly type: "controller-reconnecting" }
  | { readonly type: "controller-disconnected" }
  | ({ readonly type: "input"; readonly seq: number } & DriveInput)
  | { readonly type: "signal"; readonly signal: Signal }
  /** The phone's answer to a ping the game sent through the server; `t` is the game's send time. */
  | { readonly type: "pong"; readonly t: number };

// ------------------------------------------------------------------ game page → server

export type HostToServer =
  | { readonly type: "signal"; readonly signal: Signal }
  | { readonly type: "ping"; readonly t: number };

// ------------------------------------------------------------------ server → phone

/** "resume": the resume token is unknown, used up or too old (the game stopped waiting). */
export type RefusalReason = "wifi" | "origin" | "bad-code" | "expired" | "locked" | "busy" | "malformed" | "resume";

export type ServerToController =
  /** `token` is the resume token: send it back in a "resume" message to rejoin after a drop. */
  | { readonly type: "paired"; readonly token: string }
  /** Back in the game after a drop. `token` replaces the old resume token (each works once). */
  | { readonly type: "resumed"; readonly token: string }
  | {
      readonly type: "refused";
      readonly reason: RefusalReason;
      readonly message: string;
      /** Wrong attempts left before pairing locks, when the reason is a wrong code. */
      readonly attemptsLeft?: number;
    }
  | { readonly type: "host-left" }
  | { readonly type: "signal"; readonly signal: Signal }
  | { readonly type: "ping"; readonly t: number };

// ------------------------------------------------------------------ phone → server

export type ControllerToServer =
  | { readonly type: "pair"; readonly code: string }
  /** Rejoin the game after the connection dropped, with the token from "paired" or "resumed". */
  | { readonly type: "resume"; readonly token: string }
  /** Driving controls. `seq` goes up by one with each message; older messages are ignored. */
  | ({ readonly type: "input"; readonly seq: number } & DriveInput)
  | { readonly type: "signal"; readonly signal: Signal }
  | { readonly type: "pong"; readonly t: number };

// ------------------------------------------------------------------ phone ↔ game, over the data channel

/** Phone → game: driving input and ping answers. Game → phone: pings. */
export type PhoneToGame = Extract<ControllerToServer, { type: "input" } | { type: "pong" }>;
export type GameToPhone = { readonly type: "ping"; readonly t: number };

/** Close codes used by the server (4000–4999 are free for applications). */
export const CLOSE = {
  refused: 4001,
  replaced: 4002,
  hostLeft: 4003,
} as const;

const CODE_PATTERN = /^\d{6}$/;

/** True for a well-formed 6-digit pairing code. */
export function isPairingCode(value: unknown): value is string {
  return typeof value === "string" && CODE_PATTERN.test(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Clamp driving values to their allowed ranges. */
export function clampDrive(input: DriveInput): DriveInput {
  return {
    steering: clamp(input.steering, -1, 1),
    throttle: clamp(input.throttle, 0, 1),
    brake: clamp(input.brake, 0, 1),
    handbrake: input.handbrake,
    horn: input.horn,
    lights: input.lights,
    engine: input.engine,
    indicator: input.indicator,
    shiftUp: input.shiftUp,
    shiftDown: input.shiftDown,
    manual: input.manual,
  };
}

const INPUT_KEYS = [
  "type",
  "seq",
  "steering",
  "throttle",
  "brake",
  "handbrake",
  "horn",
  "lights",
  "engine",
  "indicator",
  "shiftUp",
  "shiftDown",
  "manual",
];

/** Check the driving fields of an input message. Returns them clamped, or null if any is wrong. */
export function parseDriveFields(record: Record<string, unknown>): DriveInput | null {
  if (
    isFiniteNumber(record.steering) &&
    isFiniteNumber(record.throttle) &&
    isFiniteNumber(record.brake) &&
    typeof record.handbrake === "boolean" &&
    typeof record.horn === "boolean" &&
    typeof record.lights === "boolean" &&
    typeof record.engine === "boolean" &&
    typeof record.shiftUp === "boolean" &&
    typeof record.shiftDown === "boolean" &&
    typeof record.manual === "boolean" &&
    INDICATORS.includes(record.indicator as Indicator)
  ) {
    return clampDrive({
      steering: record.steering,
      throttle: record.throttle,
      brake: record.brake,
      handbrake: record.handbrake,
      horn: record.horn,
      lights: record.lights,
      engine: record.engine,
      indicator: record.indicator as Indicator,
      shiftUp: record.shiftUp,
      shiftDown: record.shiftDown,
      manual: record.manual,
    });
  }
  return null;
}

/** True if the object has exactly these keys, no more, no fewer. */
function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(record);
  return own.length === keys.length && keys.every((k) => own.includes(k));
}

function parseObject(raw: string): Record<string, unknown> | null {
  if (raw.length > PAIRING.maxMessageBytes) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  return data as Record<string, unknown>;
}

/** Check a WebRTC setup message strictly. Returns null for anything else. */
export function parseSignal(value: unknown): Signal | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const s = value as Record<string, unknown>;
  if ((s.kind === "offer" || s.kind === "answer") && hasExactKeys(s, ["kind", "sdp"])) {
    return typeof s.sdp === "string" && s.sdp.length > 0 && s.sdp.length <= PEER.maxSdpChars
      ? { kind: s.kind, sdp: s.sdp }
      : null;
  }
  if (s.kind === "candidate" && hasExactKeys(s, ["kind", "candidate", "sdpMid", "sdpMLineIndex"])) {
    const okCandidate = typeof s.candidate === "string" && s.candidate.length <= PEER.maxCandidateChars;
    const okMid = s.sdpMid === null || (typeof s.sdpMid === "string" && s.sdpMid.length <= 32);
    const okIndex = s.sdpMLineIndex === null || (Number.isSafeInteger(s.sdpMLineIndex) && (s.sdpMLineIndex as number) >= 0);
    return okCandidate && okMid && okIndex
      ? {
          kind: "candidate",
          candidate: s.candidate as string,
          sdpMid: s.sdpMid as string | null,
          sdpMLineIndex: s.sdpMLineIndex as number | null,
        }
      : null;
  }
  return null;
}

function isTime(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

/** Parse a message from the game page to the server: WebRTC setup or a ping. */
export function parseHostMessage(raw: string): HostToServer | null {
  const record = parseObject(raw);
  if (!record) return null;
  if (record.type === "signal" && hasExactKeys(record, ["type", "signal"])) {
    const signal = parseSignal(record.signal);
    return signal ? { type: "signal", signal } : null;
  }
  if (record.type === "ping" && hasExactKeys(record, ["type", "t"]) && isTime(record.t)) {
    return { type: "ping", t: record.t };
  }
  return null;
}

/**
 * Parse a message from a phone. Returns null for anything that is not exactly a known
 * message: bad JSON, unknown type, missing or extra fields, wrong types, or too large.
 * Nothing from a phone is used without passing through here.
 */
export function parseControllerMessage(raw: string): ControllerToServer | null {
  const record = parseObject(raw);
  if (!record) return null;
  const keys = Object.keys(record);
  if (record.type === "signal" && hasExactKeys(record, ["type", "signal"])) {
    const signal = parseSignal(record.signal);
    return signal ? { type: "signal", signal } : null;
  }
  if (record.type === "pong" && hasExactKeys(record, ["type", "t"]) && isTime(record.t)) {
    return { type: "pong", t: record.t };
  }
  if (record.type === "pair" && keys.length === 2 && keys.includes("code") && isPairingCode(record.code)) {
    return { type: "pair", code: record.code };
  }
  if (record.type === "resume" && hasExactKeys(record, ["type", "token"]) && isResumeToken(record.token)) {
    return { type: "resume", token: record.token };
  }
  if (
    record.type === "input" &&
    hasExactKeys(record, INPUT_KEYS) &&
    Number.isSafeInteger(record.seq) &&
    (record.seq as number) >= 0
  ) {
    const drive = parseDriveFields(record);
    return drive ? { type: "input", seq: record.seq as number, ...drive } : null;
  }
  return null;
}

/** Controller address for the QR code: the controller page with the code filled in. */
export function controllerUrlFor(baseAddress: string, code: string): string {
  return `${baseAddress}${CONTROLLER_PAGE}?code=${encodeURIComponent(code)}`;
}

/** Parse a message from the phone that arrived over the data channel: only input and ping answers. */
export function parsePhoneToGame(raw: string): PhoneToGame | null {
  if (raw.length > 512) return null;
  const message = parseControllerMessage(raw);
  return message?.type === "input" || message?.type === "pong" ? message : null;
}

/** Parse a message from the game that arrived over the data channel (a ping). */
export function parseGameToPhone(raw: string): GameToPhone | null {
  const record = parseObject(raw);
  if (!record || record.type !== "ping" || !hasExactKeys(record, ["type", "t"]) || !isTime(record.t)) return null;
  return { type: "ping", t: record.t };
}

/**
 * Keeps driving input in order when it can arrive by two paths (data channel and WebSocket)
 * and the data channel may deliver out of order: accepts a message only if its sequence
 * number is higher than every one accepted before.
 */
export class InputSequencer {
  private last = -1;

  accept(seq: number): boolean {
    if (seq <= this.last) return false;
    this.last = seq;
    return true;
  }

  reset(): void {
    this.last = -1;
  }
}
