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

  // `secure`: the server runs https (`npm run dev:https`), so the phone address and the allowed
  // Origin must say https too. `dev`: the dev server lets the browser tests ask for a short
  // phone grace period (`?phoneGraceMs=` on the game page); the preview server does not.
  const attach = (httpServer: Server | null | undefined, port: number, secure: boolean, dev: boolean): void => {
    if (!httpServer) return;
    const link = attachPairingServer(httpServer, { lan, port, secure, log, allowGraceOverride: dev });
    httpServer.once("close", () => link.close());
    const where = lan.interfaceName === "loopback" ? "this computer only (no Wi-Fi found, or tests)" : `${lan.interfaceName}`;
    log(`Open the game at ${link.baseAddress} (network: ${where}).`);
    if (secure) log("https mode: the phone shows a certificate warning once; accept it to continue (tilt steering needs https).");
  };

  return {
    name: "escape-phone-link",
    configureServer(server) {
      attach(server.httpServer as Server | null, server.config.server.port ?? 5173, Boolean(server.config.server.https), true);
    },
    configurePreviewServer(server) {
      attach(server.httpServer as Server, server.config.preview.port ?? 4173, Boolean(server.config.preview.https), false);
    },
  };
}
