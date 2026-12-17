/**
 * Messages between the game page (host), the phone (controller) and the local server.
 * Shared by all three, so a change here is checked everywhere by the type checker.
 *
 * Connections use one WebSocket path. The role is chosen with `?role=host` or
 * `?role=controller`. Only the game running on this computer may be a host.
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
  /** Largest message accepted from a phone, in bytes. */
  maxMessageBytes: 1024,
} as const;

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
  | { readonly type: "controller-disconnected" };

// ------------------------------------------------------------------ server → phone

export type RefusalReason = "wifi" | "origin" | "bad-code" | "expired" | "locked" | "busy" | "malformed";

export type ServerToController =
  | { readonly type: "paired"; readonly token: string }
  | {
      readonly type: "refused";
      readonly reason: RefusalReason;
      readonly message: string;
      /** Wrong attempts left before pairing locks, when the reason is a wrong code. */
      readonly attemptsLeft?: number;
    }
  | { readonly type: "host-left" };

// ------------------------------------------------------------------ phone → server

export type ControllerToServer = { readonly type: "pair"; readonly code: string };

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

/**
 * Parse a message from a phone. Returns null for anything that is not exactly a known
 * message: bad JSON, unknown type, missing or extra fields, wrong types, or too large.
 * Nothing from a phone is used without passing through here.
 */
export function parseControllerMessage(raw: string): ControllerToServer | null {
  if (raw.length > PAIRING.maxMessageBytes) {
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null;
  }
  const record = data as Record<string, unknown>;
  const keys = Object.keys(record);
  if (record.type === "pair" && keys.length === 2 && keys.includes("code") && isPairingCode(record.code)) {
    return { type: "pair", code: record.code };
  }
  return null;
}

/** Controller address for the QR code: the controller page with the code filled in. */
export function controllerUrlFor(baseAddress: string, code: string): string {
  return `${baseAddress}${CONTROLLER_PAGE}?code=${encodeURIComponent(code)}`;
}
