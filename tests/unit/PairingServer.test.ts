import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { LOOPBACK, normalizeAddress } from "../../server/network";
import { attachPairingServer, type PairingServer } from "../../server/PairingServer";
import { CLOSE, PHONE_LINK_PATH, WIFI_REFUSAL_MESSAGE } from "../../src/net/protocol";

/**
 * Runs the real phone-link server on 127.0.0.1 and talks to it with real WebSocket clients.
 * In tests only, a client can pretend to come from another address with an
 * `x-test-from` header (the production server reads the real socket address).
 */

interface Harness {
  http: Server;
  link: PairingServer;
  port: number;
  origin: string;
}

const open: WebSocket[] = [];
let harness: Harness | null = null;

async function start(secure = false, resumeGraceMs?: number): Promise<Harness> {
  const http = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const port = (http.address() as AddressInfo).port;
  const link = attachPairingServer(http, {
    lan: LOOPBACK,
    port,
    secure,
    ...(resumeGraceMs === undefined ? {} : { resumeGraceMs }),
    clientAddress: (request: IncomingMessage) =>
      (request.headers["x-test-from"] as string | undefined) ?? normalizeAddress(request.socket.remoteAddress),
  });
  harness = { http, link, port, origin: `${secure ? "https" : "http"}://127.0.0.1:${port}` };
  return harness;
}

afterEach(async () => {
  for (const socket of open.splice(0)) socket.terminate();
  if (harness) {
    harness.link.close();
    await new Promise<void>((resolve) => harness!.http.close(() => resolve()));
    harness = null;
  }
});

/** A client that records every message it receives. */
class Client {
  readonly messages: Array<Record<string, unknown>> = [];
  closeCode: number | null = null;
  private waiters: Array<() => void> = [];

  constructor(readonly socket: WebSocket) {
    open.push(socket);
    socket.on("message", (data) => {
      this.messages.push(JSON.parse(data.toString()) as Record<string, unknown>);
      this.wake();
    });
    socket.on("close", (code) => {
      this.closeCode = code;
      this.wake();
    });
  }

  send(message: unknown): void {
    this.socket.send(typeof message === "string" ? message : JSON.stringify(message));
  }

  /** Wait for the next message of a type (or any type), up to 2 s. */
  async next(type?: string): Promise<Record<string, unknown>> {
    const deadline = Date.now() + 2000;
    for (;;) {
      const index = this.messages.findIndex((m) => type === undefined || m.type === type);
      if (index >= 0) return this.messages.splice(index, 1)[0]!;
      if (Date.now() > deadline) throw new Error(`no "${type ?? "any"}" message; got ${JSON.stringify(this.messages)}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async closed(): Promise<number> {
    const deadline = Date.now() + 2000;
    while (this.closeCode === null) {
      if (Date.now() > deadline) throw new Error("socket did not close");
      await new Promise((r) => setTimeout(r, 20));
    }
    return this.closeCode;
  }

  private wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }
}

async function connect(
  h: Harness,
  role: string,
  options: { origin?: string | null; from?: string } = {},
): Promise<Client> {
  const headers: Record<string, string> = {};
  if (options.from) headers["x-test-from"] = options.from;
  const origin = options.origin === undefined ? h.origin : options.origin;
  const socket = new WebSocket(`ws://127.0.0.1:${h.port}${PHONE_LINK_PATH}?role=${role}`, {
    headers,
    ...(origin === null ? {} : { origin }),
  });
  const client = new Client(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return client;
}

/** Try to connect and return the HTTP status the server refused with. */
async function refusedStatus(h: Harness, role: string, options: { origin?: string | null; from?: string }): Promise<number> {
  const headers: Record<string, string> = {};
  if (options.from) headers["x-test-from"] = options.from;
  const origin = options.origin === undefined ? h.origin : options.origin;
  const socket = new WebSocket(`ws://127.0.0.1:${h.port}${PHONE_LINK_PATH}?role=${role}`, {
    headers,
    ...(origin === null ? {} : { origin }),
  });
  return new Promise<number>((resolve) => {
    socket.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    socket.once("error", () => resolve(-1));
    socket.once("open", () => resolve(101));
  });
}

describe("phone-link server", () => {
  it("gives the game page a 6-digit code and the QR address", async () => {
    const h = await start();
    const host = await connect(h, "host");
    const pairing = await host.next("pairing");
    expect(pairing.code).toMatch(/^\d{6}$/);
    expect(pairing.address).toBe(`http://127.0.0.1:${h.port}/`);
    expect(pairing.controllerUrl).toBe(`http://127.0.0.1:${h.port}/controller.html?code=${pairing.code as string}`);
    expect(pairing.expiresAt as number).toBeGreaterThan(pairing.serverTime as number);
  });

  it("uses https in the address, QR link and allowed Origin when the game is served over https", async () => {
    const h = await start(true);
    expect(h.link.baseAddress).toBe(`https://127.0.0.1:${h.port}/`);
    const host = await connect(h, "host");
    const pairing = await host.next("pairing");
    expect(pairing.address).toBe(`https://127.0.0.1:${h.port}/`);
    expect(pairing.controllerUrl).toBe(`https://127.0.0.1:${h.port}/controller.html?code=${pairing.code as string}`);
    // The plain-http origin is a different page now, so it is refused.
    expect(await refusedStatus(h, "controller", { origin: `http://127.0.0.1:${h.port}` })).toBe(403);
  });

  it("pairs a phone with the code and tells the game page", async () => {
    const h = await start();
    const host = await connect(h, "host");
    const { code } = await host.next("pairing");
    const phone = await connect(h, "controller");
    phone.send({ type: "pair", code });
    const paired = await phone.next("paired");
    expect(paired.token).toMatch(/^[0-9a-f]{48}$/);
    expect(await host.next("controller-connected")).toEqual({ type: "controller-connected" });
  });

  it("refuses a wrong code and says how many tries are left", async () => {
    const h = await start();
    const host = await connect(h, "host");
    const { code } = await host.next("pairing");
    const phone = await connect(h, "controller");
    const wrong = code === "000000" ? "111111" : "000000";
    phone.send({ type: "pair", code: wrong });
    expect(await phone.next("refused")).toMatchObject({ reason: "bad-code", attemptsLeft: 4 });
    // The same connection can try again with the right code.
    phone.send({ type: "pair", code });
    expect(await phone.next("paired")).toMatchObject({ type: "paired" });
  });

  it("locks pairing after 5 wrong codes and shows the lock on the game page", async () => {
    const h = await start();
    const host = await connect(h, "host");
    const { code } = await host.next("pairing");
    const phone = await connect(h, "controller");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i += 1) {
      phone.send({ type: "pair", code: wrong });
      await phone.next("refused");
    }
    phone.send({ type: "pair", code: wrong });
    expect(await phone.next("refused")).toMatchObject({ reason: "locked" });
    expect(await host.next("locked")).toMatchObject({ type: "locked" });
    phone.send({ type: "pair", code });
    expect(await phone.next("refused")).toMatchObject({ reason: "locked" });
  });

  it("refuses a phone on another network with the Wi-Fi message", async () => {
    const h = await start();
    await connect(h, "host");
    const phone = await connect(h, "controller", { from: "192.168.1.57" });
    expect(await phone.next("refused")).toEqual({ type: "refused", reason: "wifi", message: WIFI_REFUSAL_MESSAGE });
    expect(await phone.closed()).toBe(CLOSE.refused);
  });

  it("refuses a second phone while one is connected", async () => {
    const h = await start();
    const host = await connect(h, "host");
    const { code } = await host.next("pairing");
    const first = await connect(h, "controller");
    first.send({ type: "pair", code });
    await first.next("paired");
    const second = await connect(h, "controller");
    second.send({ type: "pair", code });
    expect(await second.next("refused")).toMatchObject({ reason: "busy" });
  });

  it("rejects connections from other web pages (wrong or missing Origin)", async () => {
    const h = await start();
    expect(await refusedStatus(h, "host", { origin: "http://evil.example" })).toBe(403);
    expect(await refusedStatus(h, "controller", { origin: "http://evil.example" })).toBe(403);
    expect(await refusedStatus(h, "host", { origin: null })).toBe(403);
  });

  it("only lets this computer be the game page", async () => {
    const h = await start();
    expect(await refusedStatus(h, "host", { from: "192.168.1.57" })).toBe(403);
    expect(await refusedStatus(h, "spy", {})).toBe(400);
  });

  it("closes a phone that sends malformed messages", async () => {
    const h = await start();
    await connect(h, "host");
    const phone = await connect(h, "controller");
    phone.send("{not json");
    expect(await phone.next("refused")).toMatchObject({ reason: "malformed" });
    expect(await phone.closed()).toBe(CLOSE.refused);
  });

  it("gives the game page a new code when the phone disconnects", async () => {
    // No reconnect grace period here (0): the phone's place is freed at once.
    const h = await start(false, 0);
    const host = await connect(h, "host");
    const first = await host.next("pairing");
    const phone = await connect(h, "controller");
    phone.send({ type: "pair", code: first.code });
    await phone.next("paired");
    await host.next("controller-connected");
    phone.socket.close();
    expect(await host.next("controller-disconnected")).toEqual({ type: "controller-disconnected" });
    const second = await host.next("pairing");
    expect(second.code).not.toBe(first.code);
  });

  it("tells the phone when the game page closes", async () => {
    const h = await start();
    const host = await connect(h, "host");
    const { code } = await host.next("pairing");
    const phone = await connect(h, "controller");
    phone.send({ type: "pair", code });
    await phone.next("paired");
    host.socket.close();
    expect(await phone.next("host-left")).toEqual({ type: "host-left" });
    expect(await phone.closed()).toBe(CLOSE.hostLeft);
  });

  it("leaves other upgrade requests (like Vite's hot reload) alone", async () => {
    const h = await start();
    let seenByOther = false;
    h.http.on("upgrade", (request, socket) => {
      if (request.url === "/other") {
        seenByOther = true;
        socket.destroy();
      }
    });
    const socket = new WebSocket(`ws://127.0.0.1:${h.port}/other`, { origin: h.origin });
    await new Promise<void>((resolve) => {
      socket.once("error", () => resolve());
      socket.once("close", () => resolve());
    });
    expect(seenByOther).toBe(true);
  });
});

describe("driving input through the server", () => {
  async function pairedPair(): Promise<{ host: Client; phone: Client }> {
    const h = await start();
    const host = await connect(h, "host");
    const { code } = await host.next("pairing");
    const phone = await connect(h, "controller");
    phone.send({ type: "pair", code });
    await phone.next("paired");
    await host.next("controller-connected");
    return { host, phone };
  }
  const drive = (seq: number, fields: Record<string, unknown> = {}) => ({
    type: "input",
    seq,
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
    ...fields,
  });

  it("passes the phone's controls to the game page, clamped", async () => {
    const { host, phone } = await pairedPair();
    phone.send(drive(1, { steering: -0.6, throttle: 5 }));
    expect(await host.next("input")).toEqual({ type: "input", seq: 1, steering: -0.6, throttle: 1, brake: 0, handbrake: false, horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false });
  });

  it("drops stale and repeated messages (sequence number not higher than the last)", async () => {
    const { host, phone } = await pairedPair();
    phone.send(drive(5, { steering: 0.5 }));
    phone.send(drive(4, { steering: -1 })); // older: dropped
    phone.send(drive(5, { steering: -1 })); // repeat: dropped
    phone.send(drive(6, { steering: 0.7 }));
    expect((await host.next("input")).steering).toBe(0.5);
    expect((await host.next("input")).steering).toBe(0.7);
    await new Promise((r) => setTimeout(r, 100));
    expect(host.messages.filter((m) => m.type === "input")).toEqual([]);
  });

  it("drops malformed messages from a paired phone without dropping the phone", async () => {
    const { host, phone } = await pairedPair();
    phone.send("{bad json");
    phone.send({ type: "input", seq: 1, steering: "left", throttle: 0, brake: 0, handbrake: false, horn: false, lights: false, engine: false, indicator: "off", shiftUp: false, shiftDown: false, manual: false });
    phone.send({ type: "pair", code: "123456" });
    phone.send(drive(2, { throttle: 1 }));
    expect(await host.next("input")).toMatchObject({ throttle: 1 });
    expect(phone.closeCode).toBeNull();
  });

  it("ignores driving input from a phone that has not paired", async () => {
    const h = await start();
    const host = await connect(h, "host");
    await host.next("pairing");
    const phone = await connect(h, "controller");
    phone.send(drive(1, { throttle: 1 }));
    await new Promise((r) => setTimeout(r, 150));
    expect(host.messages.filter((m) => m.type === "input")).toEqual([]);
    expect(phone.closeCode).toBeNull();
  });

  it("limits a flooding phone to about one second's worth of messages", async () => {
    const { host, phone } = await pairedPair();
    for (let seq = 1; seq <= 300; seq += 1) phone.send(drive(seq, { steering: (seq % 2) * 0.1 }));
    await new Promise((r) => setTimeout(r, 400));
    const received = host.messages.filter((m) => m.type === "input").length;
    expect(received).toBeGreaterThan(30);
    // 60 burst + refill during the ~0.4 s window; far fewer than the 300 sent.
    expect(received).toBeLessThan(120);
  });

  describe("direct link setup (WebRTC) through the server", () => {
    const offer = { kind: "offer", sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n" };
    const candidate = { kind: "candidate", candidate: "candidate:1 1 udp 2122260223 192.168.1.20 50000 typ host", sdpMid: "0", sdpMLineIndex: 0 };

    it("passes the phone's setup messages to its game, and the game's back to that phone", async () => {
      const { host, phone } = await pairedPair();
      phone.send({ type: "signal", signal: offer });
      expect(await host.next("signal")).toEqual({ type: "signal", signal: offer });
      host.send({ type: "signal", signal: { kind: "answer", sdp: "v=0\r\n" } });
      expect(await phone.next("signal")).toEqual({ type: "signal", signal: { kind: "answer", sdp: "v=0\r\n" } });
      host.send({ type: "signal", signal: candidate });
      expect(await phone.next("signal")).toEqual({ type: "signal", signal: candidate });
    });

    it("passes pings from the game to the phone and answers back, to measure the delay", async () => {
      const { host, phone } = await pairedPair();
      host.send({ type: "ping", t: 1234.5 });
      expect(await phone.next("ping")).toEqual({ type: "ping", t: 1234.5 });
      phone.send({ type: "pong", t: 1234.5 });
      expect(await host.next("pong")).toEqual({ type: "pong", t: 1234.5 });
    });

    it("ignores setup messages before pairing, and from a game with no phone", async () => {
      const h = await start();
      const host = await connect(h, "host");
      await host.next("pairing");
      host.send({ type: "signal", signal: offer }); // no phone yet: dropped
      const phone = await connect(h, "controller");
      phone.send({ type: "signal", signal: offer }); // not paired: ignored, not refused
      phone.send({ type: "pong", t: 1 });
      await new Promise((r) => setTimeout(r, 150));
      expect(phone.closeCode).toBeNull();
      expect(phone.messages).toEqual([]);
      expect(host.messages.filter((m) => m.type === "signal" || m.type === "pong")).toEqual([]);
    });

    it("drops malformed or oversized setup messages", async () => {
      const { host, phone } = await pairedPair();
      phone.send({ type: "signal", signal: { kind: "offer", sdp: "x".repeat(7000) } });
      phone.send({ type: "signal", signal: { kind: "offer", sdp: "v=0", extra: 1 } });
      phone.send({ type: "signal", signal: { kind: "hack" } });
      host.send({ type: "signal", signal: { kind: "candidate", candidate: 5, sdpMid: null, sdpMLineIndex: null } });
      host.send({ type: "ping", t: -1 });
      await new Promise((r) => setTimeout(r, 150));
      expect(host.messages.filter((m) => m.type === "signal")).toEqual([]);
      expect(phone.messages.filter((m) => m.type === "signal" || m.type === "ping")).toEqual([]);
      expect(phone.closeCode).toBeNull();
    });
  });
});
