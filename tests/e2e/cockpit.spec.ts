import { expect, test, type Page } from "@playwright/test";
import { GameConfig } from "../../src/core/GameConfig";

interface Snapshot {
  x: number;
  z: number;
  heading: number;
  speed: number;
  cameraX: number;
  cameraY: number;
  cameraZ: number;
  lookYaw: number;
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot();
  });
}

async function openGame(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  await page.goto("/");
  await expect(page.locator("#game canvas")).toHaveCount(1);
  await expect.poll(async () => (await snapshot(page)).cameraY).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  return problems;
}

/** Horizontal distance between the driver's eyes and the car's origin. */
function eyeDistanceFromCar(s: Snapshot): number {
  return Math.hypot(s.cameraX - s.x, s.cameraZ - s.z);
}

test.describe("cockpit camera", () => {
  test("the camera sits inside the car at driver eye height", async ({ page }) => {
    const problems = await openGame(page);
    const s = await snapshot(page);
    expect(s.cameraY).toBeCloseTo(GameConfig.cockpit.eyeHeight, 2);
    expect(eyeDistanceFromCar(s)).toBeLessThan(0.5);
    expect(problems).toEqual([]);
  });

  test("the camera stays inside the car while driving", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(2000);
    await page.keyboard.up("KeyW");

    const s = await snapshot(page);
    expect(s.z).toBeLessThan(-5);
    expect(s.cameraY).toBeCloseTo(GameConfig.cockpit.eyeHeight, 2);
    expect(eyeDistanceFromCar(s)).toBeLessThan(0.5);
  });

  test("steering alone does not turn the view (look-around needs C)", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyD");
    await page.waitForTimeout(1000);
    await page.keyboard.up("KeyD");
    expect(Math.abs((await snapshot(page)).lookYaw)).toBeLessThan(0.01);
  });

  test("holding C and D turns the view right, within the cabin limit", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyC");
    await page.keyboard.down("KeyD");

    const seen: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      await page.waitForTimeout(150);
      seen.push((await snapshot(page)).lookYaw);
    }
    await page.keyboard.up("KeyD");
    await page.keyboard.up("KeyC");

    const max = Math.max(...seen);
    expect(max).toBeGreaterThan(GameConfig.cockpit.maxLookYaw * 0.9);
    expect(max).toBeLessThanOrEqual(GameConfig.cockpit.maxLookYaw + 1e-6);
  });

  test("releasing C returns the view to straight ahead", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyC");
    await page.keyboard.down("KeyA");
    await page.waitForTimeout(800);
    await page.keyboard.up("KeyA");
    await page.keyboard.up("KeyC");

    await expect
      .poll(async () => Math.abs((await snapshot(page)).lookYaw), { timeout: 3000 })
      .toBeLessThan(0.01);
  });

  test("screenshot of the cockpit view while driving", async ({ page }, testInfo) => {
    await openGame(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(1500);
    // Hold D briefly so the screenshot shows the wheel turned while the car is still on the road.
    await page.keyboard.down("KeyD");
    await page.waitForTimeout(150);

    // Check the car is still on the 12 m wide test road at the moment of the screenshot.
    // (Capturing a screenshot can take over a second with software rendering, and keys are still held.)
    const atCapture = await snapshot(page);
    const path = testInfo.outputPath("cockpit-view.png");
    await page.screenshot({ path });
    await page.keyboard.up("KeyD");
    await page.keyboard.up("KeyW");
    await testInfo.attach("cockpit-view", { path, contentType: "image/png" });

    expect(Math.abs(atCapture.x)).toBeLessThan(6);
  });
});
