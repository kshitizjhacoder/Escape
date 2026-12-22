import { parseSignal, type RefusalReason, type ServerToController } from "../src/net/protocol";

const REASONS: readonly RefusalReason[] = ["wifi", "origin", "bad-code", "expired", "locked", "busy", "malformed", "resume"];

/** Parse a message from the server. Returns null for anything unexpected. */
export function parseServerToController(raw: string): ServerToController | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "paired" && typeof m.token === "string") {
    return { type: "paired", token: m.token };
  }
  if (m.type === "resumed" && typeof m.token === "string") {
    return { type: "resumed", token: m.token };
  }
  if (m.type === "host-left") {
    return { type: "host-left" };
  }
  if (m.type === "signal") {
    const signal = parseSignal(m.signal);
    return signal ? { type: "signal", signal } : null;
  }
  if (m.type === "ping" && typeof m.t === "number" && Number.isFinite(m.t)) {
    return { type: "ping", t: m.t };
  }
  if (
    m.type === "refused" &&
    typeof m.reason === "string" &&
    (REASONS as readonly string[]).includes(m.reason) &&
    typeof m.message === "string"
  ) {
    const reason = m.reason as RefusalReason;
    return typeof m.attemptsLeft === "number"
      ? { type: "refused", reason, message: m.message, attemptsLeft: m.attemptsLeft }
      : { type: "refused", reason, message: m.message };
  }
  return null;
}

/** What the phone screen shows. */
export type ControllerView =
  | { readonly kind: "connecting" }
  | { readonly kind: "enter-code"; readonly message: string }
  | { readonly kind: "paired" }
  /** The connection dropped; the phone is reconnecting by itself (controls released). */
  | { readonly kind: "reconnecting" }
  | { readonly kind: "refused"; readonly message: string; readonly canRetry: boolean }
  | { readonly kind: "host-left" }
  | { readonly kind: "lost" };

/**
 * Next screen after a server message. Setup messages and pings do not change the screen. A wrong or expired code lets the player type the code
 * again on the same connection. Other refusals close the connection and offer "Try again".
 */
export function viewAfter(message: ServerToController, current: ControllerView = { kind: "connecting" }): ControllerView {
  switch (message.type) {
    case "signal":
    case "ping":
      return current;
    case "paired":
    case "resumed":
      return { kind: "paired" };
    case "host-left":
      return { kind: "host-left" };
    case "refused":
      // "resume": the game stopped waiting for this phone; the connection stays open, so the
      // player can type the new code straight away.
      if (message.reason === "bad-code" || message.reason === "expired" || message.reason === "locked" || message.reason === "resume") {
        return { kind: "enter-code", message: message.message };
      }
      return { kind: "refused", message: message.message, canRetry: true };
  }
}

/** Read the pairing code from the page address (`?code=123456`), or null if missing or malformed. */
export function codeFromUrl(search: string): string | null {
  const code = new URLSearchParams(search).get("code");
  return code !== null && /^\d{6}$/.test(code) ? code : null;
}
