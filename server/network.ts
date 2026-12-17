/**
 * Network helpers for the phone link: which address to serve on, and the "same Wi-Fi" check.
 *
 * Browsers cannot read the Wi-Fi network name, so "same Wi-Fi" is checked by address:
 * the phone's IPv4 address must be in the same private subnet as the laptop's.
 */

/** One IPv4 address of a network interface (the shape `os.networkInterfaces()` returns). */
export interface InterfaceAddress {
  readonly address: string;
  readonly netmask: string;
  readonly family: string | number;
  readonly internal: boolean;
}

/** The address the game is served on, and its subnet mask. */
export interface LanAddress {
  readonly address: string;
  readonly netmask: string;
  readonly interfaceName: string;
}

/** Interfaces that are usually virtual (WSL, Hyper-V, VPNs, virtual machines) and not the Wi-Fi. */
const VIRTUAL_INTERFACE = /vethernet|virtual|vmware|vbox|hyper-v|docker|wsl|loopback|tailscale|zerotier|vpn|tap|tun/i;
const WIFI_INTERFACE = /wi-?fi|wlan|wireless|airport|^en0$/i;

/** Parse dotted IPv4 into a 32-bit unsigned number, or null if it is not IPv4. */
export function ipv4ToNumber(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value >>> 0;
}

/** Strip the IPv6 wrapper Node puts round IPv4 addresses (`::ffff:192.168.1.5`). */
export function normalizeAddress(address: string | undefined): string {
  if (!address) return "";
  return address.startsWith("::ffff:") ? address.slice(7) : address;
}

export function isLoopback(address: string): boolean {
  const a = normalizeAddress(address);
  return a === "::1" || a.startsWith("127.");
}

/** True for private (home and office network) IPv4 addresses: 10/8, 172.16/12, 192.168/16. */
export function isPrivateIPv4(address: string): boolean {
  const n = ipv4ToNumber(normalizeAddress(address));
  if (n === null) return false;
  const a = n >>> 24;
  const b = (n >>> 16) & 0xff;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * True when the phone (`client`) is on the same network as the server.
 *
 * - Server on a private LAN address: the phone must have a private IPv4 address in the
 *   same subnet (same Wi-Fi). Mobile data, other networks and IPv6-only phones fail.
 * - Server on loopback (127.0.0.1, used by the automated tests): only clients on this
 *   computer are allowed.
 */
export function isSameNetwork(client: string, server: LanAddress): boolean {
  const c = normalizeAddress(client);
  if (isLoopback(server.address)) {
    return isLoopback(c);
  }
  if (!isPrivateIPv4(server.address) || !isPrivateIPv4(c)) {
    return false;
  }
  const mask = ipv4ToNumber(server.netmask);
  const serverN = ipv4ToNumber(server.address);
  const clientN = ipv4ToNumber(c);
  if (mask === null || serverN === null || clientN === null || mask === 0) {
    return false;
  }
  return ((serverN & mask) >>> 0) === ((clientN & mask) >>> 0);
}

/** True when the connection comes from this computer (the game page, not a phone). */
export function isThisComputer(client: string, server: LanAddress): boolean {
  const c = normalizeAddress(client);
  return isLoopback(c) || c === server.address;
}

/**
 * Choose the laptop's Wi-Fi address from its network interfaces.
 * Prefers interfaces named like Wi-Fi, then any other real interface, and skips virtual
 * adapters (WSL, Hyper-V, VPNs). Only private IPv4 addresses are used. Returns null when
 * there is none (no network).
 */
export function pickLanAddress(
  interfaces: Record<string, readonly InterfaceAddress[] | undefined>,
): LanAddress | null {
  const candidates: Array<LanAddress & { score: number }> = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!addresses || VIRTUAL_INTERFACE.test(name)) continue;
    for (const entry of addresses) {
      const isV4 = entry.family === "IPv4" || entry.family === 4;
      if (!isV4 || entry.internal || !isPrivateIPv4(entry.address)) continue;
      const score = (WIFI_INTERFACE.test(name) ? 2 : 1) + (entry.address.startsWith("192.168.") ? 0.5 : 0);
      candidates.push({ address: entry.address, netmask: entry.netmask, interfaceName: name, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return best ? { address: best.address, netmask: best.netmask, interfaceName: best.interfaceName } : null;
}

/** The loopback address, used when there is no network or for automated tests. */
export const LOOPBACK: LanAddress = { address: "127.0.0.1", netmask: "255.0.0.0", interfaceName: "loopback" };

/**
 * Where to serve the game. `ESCAPE_HOST=127.0.0.1` forces loopback (automated tests).
 * Otherwise the Wi-Fi address, or loopback if there is no network.
 */
export function resolveLanAddress(
  env: Record<string, string | undefined>,
  interfaces: Record<string, readonly InterfaceAddress[] | undefined>,
): LanAddress {
  const forced = env.ESCAPE_HOST;
  if (forced) {
    if (isLoopback(forced)) return LOOPBACK;
    for (const [name, addresses] of Object.entries(interfaces)) {
      const match = addresses?.find((a) => a.address === forced);
      if (match) return { address: match.address, netmask: match.netmask, interfaceName: name };
    }
    throw new Error(`ESCAPE_HOST=${forced} is not an address of this computer`);
  }
  return pickLanAddress(interfaces) ?? LOOPBACK;
}
