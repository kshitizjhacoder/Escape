import { defineConfig, devices } from "@playwright/test";

// ESCAPE_PORT (default 5173) must match the dev server's port in vite.config.ts.
const PORT = Number(process.env.ESCAPE_PORT) || 5173;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // Police and civilian traffic off by default, so nothing hits the car while other features
    // are tested. The police, chase and traffic specs switch on what they need.
    storageState: {
      cookies: [],
      origins: [{ origin: `http://127.0.0.1:${PORT}`, localStorage: [
        { name: "escape.police", value: "off" },
        { name: "escape.traffic", value: "off" },
      ] }],
    },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 720 },
        // Software WebGL so the tests also run on machines without a usable GPU.
        launchOptions: {
          args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
        },
      },
    },
  ],
  webServer: {
    command: "npm run dev",
    // Serve on this computer only, so the tests do not depend on the Wi-Fi. The phone tests
    // open the controller page from a second (emulated phone) browser on the same machine.
    env: { ESCAPE_HOST: "127.0.0.1", ESCAPE_PORT: String(PORT) },
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
