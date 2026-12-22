import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { defineConfig } from "vite";
import { resolveLanAddress } from "./server/network";
import { phoneLinkPlugin } from "./server/vitePhoneLink";

// The game is served on this computer's Wi-Fi address (not on every network interface),
// so a phone on the same Wi-Fi can open the controller page. ESCAPE_HOST=127.0.0.1 forces
// this computer only (used by the automated browser tests).
const lan = resolveLanAddress(process.env, networkInterfaces());

// ESCAPE_PORT moves the dev server off 5173 (so two checkouts can run their browser tests at once).
const devPort = Number(process.env.ESCAPE_PORT) || 5173;

// base "./" keeps asset paths relative, so the same build works
// on GitHub Pages subpaths and from the local game server later.
//
// https mode (`npm run dev:https`, or ESCAPE_HTTPS=1): served over https with a self-signed
// certificate, because phones only give the tilt sensors to https pages. Plain `npm run dev`
// stays http (the browser tests use it).
export default defineConfig(({ mode }) => ({
  base: "./",
  plugins: [
    ...(process.env.ESCAPE_HTTPS === "1" || mode === "https" ? [basicSsl({ name: "project-escape" })] : []),
    phoneLinkPlugin(lan),
  ],
  server: {
    host: lan.address,
    port: devPort,
    strictPort: true,
  },
  preview: {
    host: lan.address,
    port: 4173,
    strictPort: true,
  },
  build: {
    target: "es2022",
    sourcemap: true,
    rollupOptions: {
      // Two pages: the game (TV) and the phone controller.
      input: {
        main: resolve(__dirname, "index.html"),
        controller: resolve(__dirname, "controller.html"),
      },
    },
  },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
}));
