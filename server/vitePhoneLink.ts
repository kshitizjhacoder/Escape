import type { Server } from "node:http";
import type { Plugin } from "vite";
import type { LanAddress } from "./network";
import { attachPairingServer } from "./PairingServer";

/**
 * Vite plugin: runs the phone-link server inside `npm run dev` and `npm run preview`, on the
 * same address and port as the game, so the game page, the phone page and the pairing
 * connection all share one origin.
 */
export function phoneLinkPlugin(lan: LanAddress): Plugin {
  const log = (message: string): void => console.log(`  [phone link] ${message}`);

  const attach = (httpServer: Server | null | undefined, port: number): void => {
    if (!httpServer) return;
    const link = attachPairingServer(httpServer, { lan, port, log });
    httpServer.once("close", () => link.close());
    const where = lan.interfaceName === "loopback" ? "this computer only (no Wi-Fi found, or tests)" : `${lan.interfaceName}`;
    log(`Open the game at ${link.baseAddress} (network: ${where}).`);
  };

  return {
    name: "escape-phone-link",
    configureServer(server) {
      attach(server.httpServer as Server | null, server.config.server.port ?? 5173);
    },
    configurePreviewServer(server) {
      attach(server.httpServer as Server, server.config.preview.port ?? 4173);
    },
  };
}
