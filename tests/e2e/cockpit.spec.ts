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
  mirrorFrames: number;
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
  // These tests check the cockpit, so open the game in the cockpit view (the default is third person).
  await page.goto("/?view=cockpit");
  await expect(page.locator("#game canvas")).toHaveCount(1);
  // Skip the phone linking screen.
  await page.click("#start-keyboard");
  await expect.poll(async () => (await snapshot(page)).cameraY).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  return problems;
}

/** Horizontal distance between the driver's eyes and the car's origin. */
function eyeDistanceFromCar(s: Snapshot): number {
  return Math.hypot(s.cameraX - s.x, s.cameraZ - s.z);
}

/** Where the driver's eyes should be: the left seat, as set in GameConfig. */
const SEAT_DISTANCE = Math.hypot(GameConfig.cockpit.eyeSide, GameConfig.cockpit.eyeForward);

test.describe("cockpit camera", () => {
  test("the camera sits inside the car at driver eye height", async ({ page }) => {
    const problems = await openGame(page);
    const s = await snapshot(page);
    expect(s.cameraY).toBeCloseTo(GameConfig.cockpit.eyeHeight, 2);
    // Right-hand drive: at rest the car faces -Z, so the driver's seat is on the +X side.
    expect(s.cameraX - s.x).toBeCloseTo(GameConfig.cockpit.eyeSide, 2);
    expect(s.cameraZ - s.z).toBeCloseTo(GameConfig.cockpit.eyeForward, 2);
    expect(problems).toEqual([]);
  });

  test("the camera stays inside the car while driving", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyW");
    // Software rendering in the tests draws the city at a few FPS, so wait for distance, not time.
    await expect.poll(async () => (await snapshot(page)).z, { timeout: 30_000 }).toBeLessThan(-5);
    await page.keyboard.up("KeyW");

    const s = await snapshot(page);
    expect(s.cameraY).toBeCloseTo(GameConfig.cockpit.eyeHeight, 2);
    expect(eyeDistanceFromCar(s)).toBeCloseTo(SEAT_DISTANCE, 2);
  });

  test("the mirrors keep rendering while the game runs, with no errors", async ({ page }) => {
    const problems = await openGame(page);
    const before = (await snapshot(page)).mirrorFrames;
    expect(before).toBeGreaterThan(0);
    await expect.poll(async () => (await snapshot(page)).mirrorFrames, { timeout: 15_000 }).toBeGreaterThan(before);
    expect(problems).toEqual([]);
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
    // The engine cranks (about 0.9 s) before the car moves: wait until it is really driving.
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(4);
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

  test("screenshot of the default view at rest (wheel, gauges, right and rear mirrors)", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    const path = testInfo.outputPath("cockpit-rest.png");
    await page.screenshot({ path });
    await testInfo.attach("cockpit-rest", { path, contentType: "image/png" });
    expect(problems).toEqual([]);
  });

  test("screenshot on a wide 1917×888 window, after driving 6 s down the endless road", async ({ page }, testInfo) => {
    // The poll below may take up to 40 s (the engine cranks before the car moves, and a wide
    // window renders slowly in software), so allow more than the default 30 s per test.
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1917, height: 888 });
    const problems = await openGame(page);
    await page.keyboard.down("KeyW");
    // Software rendering in the tests draws the city at a few FPS, so wait for distance, not time.
    await expect.poll(async () => (await snapshot(page)).z, { timeout: 40_000 }).toBeLessThan(-30);
    const atCapture = await snapshot(page);
    const path = testInfo.outputPath("cockpit-wide.png");
    await page.screenshot({ path });
    await page.keyboard.up("KeyW");
    await testInfo.attach("cockpit-wide", { path, contentType: "image/png" });
    expect(atCapture.z).toBeLessThan(-30);
    expect(problems).toEqual([]);
  });

  test("screenshot looking left (C + A), showing the passenger's mirror", async ({ page }, testInfo) => {
    await openGame(page);
    await page.keyboard.down("KeyC");
    await page.keyboard.down("KeyA");
    await expect
      .poll(async () => (await snapshot(page)).lookYaw, { timeout: 3000 })
      .toBeLessThan(-GameConfig.cockpit.maxLookYaw * 0.99);
    const path = testInfo.outputPath("cockpit-look-left.png");
    await page.screenshot({ path });
    await page.keyboard.up("KeyA");
    await page.keyboard.up("KeyC");
    await testInfo.attach("cockpit-look-left", { path, contentType: "image/png" });
  });
});
