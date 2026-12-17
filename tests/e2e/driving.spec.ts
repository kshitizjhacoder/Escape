import { expect, test, type Page } from "@playwright/test";
import { GameConfig } from "../../src/core/GameConfig";

/** The car starts in the centre of the left lane (traffic keeps left). */
const SPAWN_X = GameConfig.world.spawnX;

interface Snapshot {
  x: number;
  z: number;
  heading: number;
  speed: number;
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot();
  });
}

/** Collect console errors and uncaught exceptions for each test. */
function watchErrors(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  return problems;
}

async function openGame(page: Page): Promise<string[]> {
  const problems = watchErrors(page);
  await page.goto("/");
  await expect(page.locator("#game canvas")).toHaveCount(1);
  // Skip the phone linking screen.
  await page.click("#start-keyboard");
  // Wait for the first frames so the loop is running.
  await expect.poll(async () => (await snapshot(page)).x).toBe(SPAWN_X);
  await page.waitForTimeout(300);
  return problems;
}

test.describe("vehicle driving (vertical slice)", () => {
  test("loads with no console errors, at rest in the left lane", async ({ page }) => {
    const problems = await openGame(page);
    const s = await snapshot(page);
    expect(s).toMatchObject({ x: SPAWN_X, z: 0, heading: 0, speed: 0 });
    expect(problems).toEqual([]);
  });

  test("holding W accelerates the car forward (towards -Z)", async ({ page }) => {
    const problems = await openGame(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(2000);
    await page.keyboard.up("KeyW");

    const s = await snapshot(page);
    expect(s.speed).toBeGreaterThan(5);
    expect(s.z).toBeLessThan(-5);
    expect(problems).toEqual([]);
  });

  test("arrow keys drive the same as WASD", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("ArrowUp");
    await page.waitForTimeout(1500);
    await page.keyboard.up("ArrowUp");
    expect((await snapshot(page)).speed).toBeGreaterThan(5);
  });

  test("holding S brakes the car to a stop", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(2000);
    await page.keyboard.up("KeyW");
    expect((await snapshot(page)).speed).toBeGreaterThan(5);

    await page.keyboard.down("KeyS");
    await expect
      .poll(async () => (await snapshot(page)).speed, { timeout: 8000 })
      .toBeLessThanOrEqual(0);
    await page.keyboard.up("KeyS");
  });

  test("steering right turns the car right and left turns it left", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(1200);
    await page.keyboard.down("KeyD");
    await page.waitForTimeout(800);
    await page.keyboard.up("KeyD");
    const afterRight = await snapshot(page);
    expect(afterRight.heading).toBeGreaterThan(0.05);
    expect(afterRight.x).toBeGreaterThan(SPAWN_X + 0.5);

    await page.keyboard.down("KeyA");
    await page.waitForTimeout(1600);
    await page.keyboard.up("KeyA");
    await page.keyboard.up("KeyW");
    const afterLeft = await snapshot(page);
    expect(afterLeft.heading).toBeLessThan(afterRight.heading);
  });

  test("the handbrake (Space) slows the car faster than coasting", async ({ page }) => {
    await openGame(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(2000);
    await page.keyboard.up("KeyW");
    const before = (await snapshot(page)).speed;

    await page.keyboard.down("Space");
    await page.waitForTimeout(500);
    await page.keyboard.up("Space");
    const afterHandbrake = (await snapshot(page)).speed;
    expect(afterHandbrake).toBeLessThan(before - 3);
  });

  test("R resets the car to the start in the left lane", async ({ page }) => {
    const problems = await openGame(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(1500);
    await page.keyboard.up("KeyW");
    expect((await snapshot(page)).z).toBeLessThan(-1);

    await page.keyboard.press("KeyR");
    await expect
      .poll(async () => (await snapshot(page)).z)
      .toBe(0);
    expect(await snapshot(page)).toMatchObject({ x: SPAWN_X, z: 0, heading: 0, speed: 0 });
    expect(problems).toEqual([]);
  });
});
