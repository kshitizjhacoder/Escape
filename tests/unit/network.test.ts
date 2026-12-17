import { describe, expect, it } from "vitest";
import {
  type InterfaceAddress,
  isPrivateIPv4,
  isSameNetwork,
  isThisComputer,
  LOOPBACK,
  normalizeAddress,
  pickLanAddress,
  resolveLanAddress,
} from "../../server/network";

const home = { address: "192.168.1.20", netmask: "255.255.255.0", interfaceName: "Wi-Fi" };

function v4(address: string, netmask = "255.255.255.0", internal = false): InterfaceAddress {
  return { address, netmask, family: "IPv4", internal };
}

describe("same Wi-Fi check", () => {
  it("allows a phone on the same home network", () => {
    expect(isSameNetwork("192.168.1.57", home)).toBe(true);
    expect(isSameNetwork("::ffff:192.168.1.57", home)).toBe(true);
  });

  it("refuses a phone on another network, mobile data or the internet", () => {
    expect(isSameNetwork("192.168.2.57", home)).toBe(false); // another router or guest Wi-Fi
    expect(isSameNetwork("10.0.0.5", home)).toBe(false);
    expect(isSameNetwork("100.72.10.4", home)).toBe(false); // mobile carrier address
    expect(isSameNetwork("8.8.8.8", home)).toBe(false);
  });

  it("refuses IPv6 and junk addresses", () => {
    expect(isSameNetwork("fe80::1", home)).toBe(false);
    expect(isSameNetwork("", home)).toBe(false);
    expect(isSameNetwork("999.1.1.1", home)).toBe(false);
  });

  it("uses the real subnet mask (a /16 network allows more addresses)", () => {
    const office = { address: "172.20.5.9", netmask: "255.255.0.0", interfaceName: "Ethernet" };
    expect(isSameNetwork("172.20.99.1", office)).toBe(true);
    expect(isSameNetwork("172.21.0.1", office)).toBe(false);
  });

  it("when serving on loopback (tests), allows only this computer", () => {
    expect(isSameNetwork("127.0.0.1", LOOPBACK)).toBe(true);
    expect(isSameNetwork("::1", LOOPBACK)).toBe(true);
    expect(isSameNetwork("192.168.1.57", LOOPBACK)).toBe(false);
  });

  it("knows which connections come from this computer (the game page)", () => {
    expect(isThisComputer("192.168.1.20", home)).toBe(true);
    expect(isThisComputer("127.0.0.1", home)).toBe(true);
    expect(isThisComputer("192.168.1.57", home)).toBe(false);
  });

  it("recognises private addresses", () => {
    for (const a of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1"]) expect(isPrivateIPv4(a)).toBe(true);
    for (const a of ["172.15.0.1", "172.32.0.1", "11.0.0.1", "192.169.0.1"]) expect(isPrivateIPv4(a)).toBe(false);
  });

  it("strips the IPv4-in-IPv6 wrapper", () => {
    expect(normalizeAddress("::ffff:10.0.0.2")).toBe("10.0.0.2");
    expect(normalizeAddress(undefined)).toBe("");
  });
});

describe("choosing the laptop's Wi-Fi address", () => {
  it("prefers the Wi-Fi adapter and skips virtual adapters (WSL, Hyper-V, VPN)", () => {
    const picked = pickLanAddress({
      "vEthernet (WSL)": [v4("172.28.16.1", "255.255.240.0")],
      "VirtualBox Host-Only Network": [v4("192.168.56.1")],
      Ethernet: [v4("10.0.0.15")],
      "Wi-Fi": [v4("192.168.1.20")],
      "Loopback Pseudo-Interface 1": [v4("127.0.0.1", "255.0.0.0", true)],
    });
    expect(picked).toEqual({ address: "192.168.1.20", netmask: "255.255.255.0", interfaceName: "Wi-Fi" });
  });

  it("falls back to another real adapter when there is no Wi-Fi", () => {
    expect(pickLanAddress({ Ethernet: [v4("10.0.0.15")] })?.address).toBe("10.0.0.15");
  });

  it("ignores IPv6 and public addresses, and returns null with no network", () => {
    expect(
      pickLanAddress({
        "Wi-Fi": [{ address: "fe80::1", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", internal: false }],
        Ethernet: [v4("81.2.3.4")],
      }),
    ).toBeNull();
    expect(pickLanAddress({})).toBeNull();
  });

  it("serves on loopback when asked (tests) or when there is no network", () => {
    expect(resolveLanAddress({ ESCAPE_HOST: "127.0.0.1" }, { "Wi-Fi": [v4("192.168.1.20")] })).toEqual(LOOPBACK);
    expect(resolveLanAddress({}, {})).toEqual(LOOPBACK);
    expect(resolveLanAddress({}, { "Wi-Fi": [v4("192.168.1.20")] }).address).toBe("192.168.1.20");
  });

  it("rejects a forced address that this computer does not have", () => {
    expect(() => resolveLanAddress({ ESCAPE_HOST: "192.168.9.9" }, { "Wi-Fi": [v4("192.168.1.20")] })).toThrow();
  });
});
