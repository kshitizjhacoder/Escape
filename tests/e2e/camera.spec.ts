import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { GameConfig } from "../../src/core/GameConfig";

/**
 * Third-person chase camera (the default view) and the V switch to the cockpit.
 * Software rendering draws the city at 1–3 FPS, so everything waits on the debug snapshot
 * (distance, speed, view) with expect.poll, never on fixed times.
 */

interface Snapshot {
  x: number;
  z: number;
  heading: number;
  speed: number;
  cameraX: number;
  cameraY: number;
  cameraZ: number;
  lookYaw: number;
  view: "chase" | "cockpit";
  carModelVisible: boolean;
  started: boolean;
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot();
  });
}

async function openGame(page: Page, path = "/"): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  await page.goto(path);
  await expect(page.locator("#game canvas")).toHaveCount(1);
  await page.click("#start-keyboard");
  await expect.poll(async () => (await snapshot(page)).started).toBe(true);
  // Wait until the chase camera has been placed (it starts at the origin before the first frame).
  await expect.poll(async () => (await snapshot(page)).cameraY, { timeout: 15_000 }).toBeGreaterThan(1.5);
  return problems;
}

/** Camera position relative to the car: distance on the ground, and how far it is ahead (+) or behind (-). */
function relative(s: Snapshot): { distance: number; along: number; height: number } {
  const dx = s.cameraX - s.x;
  const dz = s.cameraZ - s.z;
  const fx = Math.sin(s.heading);
  const fz = -Math.cos(s.heading);
  return { distance: Math.hypot(dx, dz), along: dx * fx + dz * fz, height: s.cameraY };
}

/** Press and release a key, held long enough for a slow software-rendered frame to see it. */
async function tap(page: Page, key: string): Promise<void> {
  await page.keyboard.down(key);
  await page.waitForTimeout(150);
  await page.keyboard.up(key);
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

const c = GameConfig.chaseCamera;

test.describe("third-person chase camera", () => {
  test("the default view is the chase view, with the car model shown", async ({ page }) => {
    const problems = await openGame(page);
    const s = await snapshot(page);
    expect(s.view).toBe("chase");
    expect(s.carModelVisible).toBe(true);
    expect(problems).toEqual([]);
  });

  test("at rest the camera sits behind and above the car", async ({ page }) => {
    await openGame(page);
    const r = relative(await snapshot(page));
    expect(r.along).toBeLessThan(-c.minDistance + 0.1);
    expect(r.distance).toBeGreaterThan(c.minDistance - 0.1);
    expect(r.distance).toBeLessThan(c.distance + c.distanceAtSpeed + c.maxAccelShift + 0.5);
    expect(r.height).toBeGreaterThan(1.5);
    expect(r.height).toBeLessThan(c.height + c.heightAtSpeed + 0.8);
  });

  test("the camera stays behind the car while driving", async ({ page }) => {
    test.setTimeout(60_000);
    await openGame(page);
    await page.keyboard.down("KeyW");
    const seen: ReturnType<typeof relative>[] = [];
    await expect
      .poll(
        async () => {
          const s = await snapshot(page);
          seen.push(relative(s));
          return s.z;
        },
        { timeout: 45_000 },
      )
      .toBeLessThan(-20);
    await page.keyboard.up("KeyW");
    // Every sample while driving: behind the car, within the follow range, above the roof.
    for (const r of seen) {
      expect(r.along).toBeLessThan(0);
      expect(r.distance).toBeGreaterThan(c.minDistance - 0.2);
      expect(r.distance).toBeLessThan(c.distance + c.distanceAtSpeed + c.maxAccelShift + 0.5);
      expect(r.height).toBeGreaterThan(1.3);
    }
  });

  test("holding C with D orbits the camera round the car; letting go brings it back behind", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyC");
    await page.keyboard.down("KeyD");
    await expect.poll(async () => (await snapshot(page)).lookYaw, { timeout: 10_000 }).toBeGreaterThan(0.5);
    await page.keyboard.up("KeyD");
    await page.keyboard.up("KeyC");
    await expect.poll(async () => Math.abs((await snapshot(page)).lookYaw), { timeout: 15_000 }).toBeLessThan(0.05);
  });

  test("V switches to the cockpit view and back", async ({ page }) => {
    const problems = await openGame(page);
    await tap(page, "KeyV");
    await expect.poll(async () => (await snapshot(page)).view).toBe("cockpit");
    let s = await snapshot(page);
    expect(s.carModelVisible).toBe(false);
    // In the cockpit the camera is at the driver's eyes (right-hand seat).
    await expect.poll(async () => (await snapshot(page)).cameraY).toBeCloseTo(GameConfig.cockpit.eyeHeight, 1);
    s = await snapshot(page);
    expect(s.cameraX - s.x).toBeCloseTo(GameConfig.cockpit.eyeSide, 1);

    await tap(page, "KeyV");
    await expect.poll(async () => (await snapshot(page)).view).toBe("chase");
    await expect.poll(async () => relative(await snapshot(page)).along).toBeLessThan(-c.minDistance + 0.1);
    expect((await snapshot(page)).carModelVisible).toBe(true);
    expect(problems).toEqual([]);
  });

  test("?view=cockpit starts in the cockpit view", async ({ page }) => {
    await page.goto("/?view=cockpit");
    await expect(page.locator("#game canvas")).toHaveCount(1);
    await page.click("#start-keyboard");
    await expect.poll(async () => (await snapshot(page)).view).toBe("cockpit");
    expect((await snapshot(page)).carModelVisible).toBe(false);
  });

  test("screenshot: chase view at rest", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await shot(page, testInfo, "chase-rest");
    expect(problems).toEqual([]);
  });

  test("screenshot: chase view while turning, with the headlights up", async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await openGame(page);
    await tap(page, "KeyL");
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(6);
    await page.keyboard.down("KeyA");
    // Turn until the heading has clearly changed, so the camera lag shows the car's side.
    await expect.poll(async () => (await snapshot(page)).heading, { timeout: 20_000 }).toBeLessThan(-0.15);
    await shot(page, testInfo, "chase-turning");
    await page.keyboard.up("KeyA");
    await page.keyboard.up("KeyW");
    const r = relative(await snapshot(page));
    expect(r.distance).toBeGreaterThan(c.minDistance - 0.2);
  });

  test("screenshot: cockpit view after pressing V", async ({ page }, testInfo) => {
    await openGame(page);
    await tap(page, "KeyV");
    await expect.poll(async () => (await snapshot(page)).view).toBe("cockpit");
    await page.waitForTimeout(500);
    await shot(page, testInfo, "cockpit-after-v");
  });
});
