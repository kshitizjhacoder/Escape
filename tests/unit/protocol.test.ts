import { describe, expect, it } from "vitest";
import { codeFromUrl, parseServerToController, viewAfter } from "../../controller/pairingClient";
import { nextState, parseServerToHost } from "../../src/net/PhoneLink";
import { controllerUrlFor, isPairingCode, PAIRING, parseControllerMessage } from "../../src/net/protocol";
import { formatCode, secondsLeft } from "../../src/ui/PairingScreen";

describe("messages from the phone (server side)", () => {
  it("accepts exactly a pair message with a 6-digit code", () => {
    expect(parseControllerMessage('{"type":"pair","code":"123456"}')).toEqual({ type: "pair", code: "123456" });
  });

  it("rejects malformed JSON, unknown types, extra fields, wrong types and bad codes", () => {
    for (const raw of [
      "not json",
      "null",
      "[]",
      '"pair"',
      '{"type":"hack","code":"123456"}',
      '{"type":"pair","code":"123456","admin":true}',
      '{"type":"pair","code":123456}',
      '{"type":"pair","code":"12345"}',
      '{"type":"pair","code":"12345a"}',
      '{"type":"pair"}',
      '{"type":"pair","code":"123456","__proto__":{"x":1}}',
    ]) {
      expect(parseControllerMessage(raw), raw).toBeNull();
    }
  });

  it("rejects oversized messages", () => {
    const huge = JSON.stringify({ type: "pair", code: "123456", pad: "x".repeat(PAIRING.maxMessageBytes) });
    expect(parseControllerMessage(huge)).toBeNull();
  });

  it("checks pairing codes", () => {
    expect(isPairingCode("000123")).toBe(true);
    expect(isPairingCode("1234567")).toBe(false);
    expect(isPairingCode(123456)).toBe(false);
  });

  it("builds the QR address with the code", () => {
    expect(controllerUrlFor("http://192.168.1.20:5173/", "042137")).toBe(
      "http://192.168.1.20:5173/controller.html?code=042137",
    );
  });
});

describe("messages to the game page", () => {
  it("parses pairing, lock and connection messages and rejects anything else", () => {
    expect(
      parseServerToHost(
        '{"type":"pairing","code":"123456","controllerUrl":"u","address":"a","expiresAt":2000,"serverTime":1000}',
      ),
    ).toMatchObject({ type: "pairing", code: "123456" });
    expect(parseServerToHost('{"type":"controller-connected"}')).toEqual({ type: "controller-connected" });
    expect(parseServerToHost('{"type":"pairing","code":"123456"}')).toBeNull();
    expect(parseServerToHost("{")).toBeNull();
    expect(parseServerToHost('{"type":"other"}')).toBeNull();
  });

  it("moves the expiry onto this computer's clock", () => {
    const state = nextState(
      { kind: "connecting" },
      { type: "pairing", code: "123456", controllerUrl: "u", address: "a", expiresAt: 61_000, serverTime: 1_000 },
      500_000,
    );
    expect(state).toEqual({ kind: "waiting", code: "123456", controllerUrl: "u", address: "a", expiresAt: 560_000 });
  });

  it("goes back to waiting for a code when the phone leaves", () => {
    expect(nextState({ kind: "connected" }, { type: "controller-disconnected" }, 0)).toEqual({ kind: "connecting" });
    expect(nextState({ kind: "connecting" }, { type: "controller-connected" }, 0)).toEqual({ kind: "connected" });
  });

  it("formats the code and the countdown for the screen", () => {
    expect(formatCode("042137")).toBe("042 137");
    expect(secondsLeft(10_500, 1_000)).toBe(10);
    expect(secondsLeft(1_000, 5_000)).toBe(0);
  });
});

describe("messages to the phone", () => {
  it("parses paired, refused and host-left, and rejects anything else", () => {
    expect(parseServerToController('{"type":"paired","token":"t"}')).toEqual({ type: "paired", token: "t" });
    expect(parseServerToController('{"type":"refused","reason":"wifi","message":"m"}')).toEqual({
      type: "refused",
      reason: "wifi",
      message: "m",
    });
    expect(parseServerToController('{"type":"refused","reason":"nope","message":"m"}')).toBeNull();
    expect(parseServerToController('{"type":"paired"}')).toBeNull();
  });

  it("lets the player type the code again after a wrong or expired code", () => {
    expect(viewAfter({ type: "refused", reason: "bad-code", message: "wrong" })).toEqual({
      kind: "enter-code",
      message: "wrong",
    });
    expect(viewAfter({ type: "refused", reason: "expired", message: "old" }).kind).toBe("enter-code");
  });

  it("shows other refusals (like the Wi-Fi check) with a Try again button", () => {
    expect(viewAfter({ type: "refused", reason: "wifi", message: "not same wifi" })).toEqual({
      kind: "refused",
      message: "not same wifi",
      canRetry: true,
    });
  });

  it("reads the code from the QR address", () => {
    expect(codeFromUrl("?code=042137")).toBe("042137");
    expect(codeFromUrl("?code=42137")).toBeNull();
    expect(codeFromUrl("")).toBeNull();
  });
});
