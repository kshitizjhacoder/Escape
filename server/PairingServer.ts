import { randomBytes, randomInt } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import {
  CLOSE,
  controllerUrlFor,
  INPUT,
  PAIRING,
  parseControllerMessage,
  parseHostMessage,
  PHONE_LINK_PATH,
  type RefusalReason,
  type ServerToController,
  type ServerToHost,
  WIFI_REFUSAL_MESSAGE,
} from "../src/net/protocol";
import { isSameNetwork, isThisComputer, type LanAddress, normalizeAddress } from "./network";
import { RateLimiter } from "../src/net/RateLimiter";
import { type PairResult, SessionRegistry } from "./SessionRegistry";

export interface PairingServerOptions {
  /** The address the game is served on (the laptop's Wi-Fi address, or loopback in tests). */
  readonly lan: LanAddress;
  /** The port the game is served on. */
  readonly port: number;
  /**
   * True when the game is served over https (`npm run dev:https`). The phone's address, the QR
   * code and the allowed Origin then use https; phones need https for the tilt sensors.
   */
  readonly secure?: boolean;
  /** Rules engine. Tests pass one with a fake clock. */
  readonly registry?: SessionRegistry;
  /** Where a connection comes from. Tests override this to pretend to be on another network. */
  readonly clientAddress?: (request: IncomingMessage) => string;
  /** How often to check for expired codes, in milliseconds. */
  readonly tickMs?: number;
  /** Clock for the message rate limit. Tests pass a fake one. */
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export interface PairingServer {
  /** The address phones should open, e.g. http://192.168.1.5:5173/ (https in the https mode). */
  readonly baseAddress: string;
  close(): void;
}

/** Default rules engine with real time and cryptographic randomness. */
export function createRegistry(): SessionRegistry {
  return new SessionRegistry({
    now: () => Date.now(),
    randomCode: () => randomInt(0, 1_000_000).toString().padStart(6, "0"),
    randomToken: () => randomBytes(24).toString("hex"),
  });
}

/**
 * Attach the phone-link WebSocket server to an HTTP server (the Vite dev server, or the
 * local game server later). It only handles upgrades on PHONE_LINK_PATH and leaves every
 * other request alone.
 *
 * Checks on every connection:
 * - The Origin header must be the game's own address (stops other web pages opened on the
 *   TV browser from taking control).
 * - A host (game page) must be on this computer.
 * - A controller (phone) must be on the same Wi-Fi; otherwise it is told why and closed.
 */
export function attachPairingServer(httpServer: Server, options: PairingServerOptions): PairingServer {
  const { lan, port } = options;
  const registry = options.registry ?? createRegistry();
  const clientAddress = options.clientAddress ?? ((request) => normalizeAddress(request.socket.remoteAddress));
  const log = options.log ?? (() => undefined);
  const now = options.now ?? (() => Date.now());
  const scheme = options.secure === true ? "https" : "http";
  const baseAddress = `${scheme}://${lan.address}:${port}/`;
  const allowedOrigin = `${scheme}://${lan.address}:${port}`;

  const wss = new WebSocketServer({ noServer: true, maxPayload: PAIRING.maxMessageBytes });
  const hosts = new Map<number, WebSocket>();
  const controllers = new Map<number, WebSocket>();
  let nextControllerId = 1;

  const sendHost = (sessionId: number, message: ServerToHost): void => {
    const socket = hosts.get(sessionId);
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };
  const sendController = (socket: WebSocket, message: ServerToController): void => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const sendPairing = (sessionId: number): void => {
    const session = registry.getSession(sessionId);
    if (!session || session.code === null) return;
    const now = Date.now();
    if (registry.lockedUntil > now) {
      sendHost(sessionId, { type: "locked", until: registry.lockedUntil, serverTime: now });
      return;
    }
    sendHost(sessionId, {
      type: "pairing",
      code: session.code,
      controllerUrl: controllerUrlFor(baseAddress, session.code),
      address: baseAddress,
      expiresAt: session.expiresAt,
      serverTime: now,
    });
  };

  const refuse = (socket: WebSocket, reason: RefusalReason, message: string, close: boolean, attemptsLeft?: number): void => {
    sendController(socket, attemptsLeft === undefined
      ? { type: "refused", reason, message }
      : { type: "refused", reason, message, attemptsLeft });
    if (close) socket.close(CLOSE.refused, reason);
  };

  const handleHost = (socket: WebSocket): void => {
    const session = registry.createSession();
    hosts.set(session.id, socket);
    log(`Game page connected (session ${session.id}).`);
    sendPairing(session.id);

    // The game page sends WebRTC setup messages and pings for its paired phone. They are passed
    // on to that phone only; with no phone paired they are dropped.
    const limiter = new RateLimiter(INPUT.maxMessagesPerSecond, INPUT.maxMessagesPerSecond, now());
    socket.on("message", (data, isBinary) => {
      if (!limiter.take(now())) return;
      const message = isBinary ? null : parseHostMessage(data.toString());
      if (!message) return;
      const controllerId = registry.controllerOf(session.id);
      const phone = controllerId === null ? undefined : controllers.get(controllerId);
      if (!phone) return;
      sendController(phone, message.type === "signal" ? { type: "signal", signal: message.signal } : { type: "ping", t: message.t });
    });
    socket.on("close", () => {
      hosts.delete(session.id);
      const controllerId = registry.removeSession(session.id);
      if (controllerId !== null) {
        const phone = controllers.get(controllerId);
        if (phone) {
          sendController(phone, { type: "host-left" });
          phone.close(CLOSE.hostLeft, "host left");
        }
      }
    });
  };

  const handleController = (socket: WebSocket): void => {
    const controllerId = nextControllerId;
    nextControllerId += 1;
    controllers.set(controllerId, socket);
    // Allow a burst of one second's worth of messages, then the steady rate.
    const limiter = new RateLimiter(INPUT.maxMessagesPerSecond, INPUT.maxMessagesPerSecond, now());
    let lastSeq = -1;

    socket.on("message", (data, isBinary) => {
      if (!limiter.take(now())) {
        return; // Too many messages: drop silently.
      }
      const message = isBinary ? null : parseControllerMessage(data.toString());
      const sessionId = registry.sessionOfController(controllerId);

      if (sessionId !== null) {
        // Paired: driving input, WebRTC setup and ping answers go to the game. Anything else,
        // and stale or repeated input (seq not higher than the last one), is dropped.
        if (message?.type === "input") {
          if (message.seq <= lastSeq) return;
          lastSeq = message.seq;
          sendHost(sessionId, message);
        } else if (message?.type === "signal") {
          sendHost(sessionId, { type: "signal", signal: message.signal });
        } else if (message?.type === "pong") {
          sendHost(sessionId, { type: "pong", t: message.t });
        }
        return;
      }

      if (!message) {
        refuse(socket, "malformed", "The phone sent a message the game does not understand. Reload the page.", true);
        return;
      }
      if (message.type !== "pair") {
        return; // Input or setup before pairing (for example from a page that reconnected): ignore.
      }
      reportPair(socket, registry.pair(message.code, controllerId));
    });

    socket.on("close", () => {
      controllers.delete(controllerId);
      const sessionId = registry.releaseController(controllerId);
      if (sessionId !== null) {
        log(`Phone disconnected (session ${sessionId}).`);
        sendHost(sessionId, { type: "controller-disconnected" });
        sendPairing(sessionId);
      }
    });
  };

  const reportPair = (socket: WebSocket, result: PairResult): void => {
    if (result.ok) {
      log(`Phone paired (session ${result.sessionId}).`);
      sendController(socket, { type: "paired", token: result.token });
      sendHost(result.sessionId, { type: "controller-connected" });
      return;
    }
    switch (result.reason) {
      case "bad-code":
        refuse(
          socket,
          "bad-code",
          `That code is not right. Check the 6-digit code on the screen. ${result.attemptsLeft} ${result.attemptsLeft === 1 ? "try" : "tries"} left.`,
          false,
          result.attemptsLeft,
        );
        return;
      case "expired":
        refuse(socket, "expired", "That code has expired. Scan the new QR code on the screen.", false);
        return;
      case "busy":
        refuse(socket, "busy", "Another phone is already connected to this game.", true);
        return;
      case "locked": {
        const seconds = Math.max(1, Math.ceil((result.until - Date.now()) / 1000));
        refuse(socket, "locked", `Too many wrong codes. Pairing is locked for ${seconds} seconds.`, false);
        // Every game page shows the lock, and its old code is no longer valid.
        for (const sessionId of hosts.keys()) sendPairing(sessionId);
        return;
      }
    }
  };

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== PHONE_LINK_PATH) {
      return; // Not ours (for example Vite's own hot-reload connection).
    }
    const reject = (status: string): void => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };

    if (request.headers.origin !== allowedOrigin) {
      log(`Refused a connection from another web page (Origin: ${request.headers.origin ?? "none"}).`);
      reject("403 Forbidden");
      return;
    }
    const role = url.searchParams.get("role");
    const from = clientAddress(request);

    if (role === "host") {
      if (!isThisComputer(from, lan)) {
        reject("403 Forbidden");
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => handleHost(ws));
      return;
    }
    if (role === "controller") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        if (!isSameNetwork(from, lan)) {
          log(`Refused a phone at ${from}: not on the same network as ${lan.address}.`);
          refuse(ws, "wifi", WIFI_REFUSAL_MESSAGE, true);
          return;
        }
        handleController(ws);
      });
      return;
    }
    reject("400 Bad Request");
  };

  httpServer.on("upgrade", onUpgrade);

  const timer = setInterval(() => {
    const { rotated } = registry.tick();
    for (const sessionId of rotated) sendPairing(sessionId);
  }, options.tickMs ?? 1000);
  timer.unref?.();

  return {
    baseAddress,
    close: () => {
      clearInterval(timer);
      httpServer.off("upgrade", onUpgrade);
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}
