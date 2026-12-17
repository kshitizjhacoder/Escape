import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { GameConfig } from "../../src/core/GameConfig";

interface Snapshot {
  x: number;
  z: number;
  speed: number;
  cityBlocks: number;
  drawCalls: number;
  triangles: number;
  hits: number;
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
  await page.click("#start-keyboard");
  await page.waitForTimeout(400);
  return problems;
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

const FULL_CITY = (2 * GameConfig.world.blockRadius + 1) ** 2;

test.describe("city", () => {
  test("the city is built around the car when the game starts", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    const s = await snapshot(page);
    expect(s.cityBlocks).toBe(FULL_CITY);
    // Each block is at most seven meshes (plain, two facades, leaves, bark, lamp bulbs, grass); the street pattern is a handful more.
    expect(s.drawCalls).toBeGreaterThan(20);
    expect(s.drawCalls).toBeLessThan(FULL_CITY * 7 + 40);
    testInfo.annotations.push({ type: "render", description: `${s.drawCalls} draw calls, ${s.triangles} triangles` });
    console.log(`[city] ${s.drawCalls} draw calls, ${s.triangles} triangles, ${s.cityBlocks} blocks`);
    await shot(page, testInfo, "city-start");
    expect(problems).toEqual([]);
  });

  test("driving down the street, the city keeps going", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await page.keyboard.down("KeyW");
    // Software rendering in the tests runs this scene at a few FPS, so wait for distance, not time.
    await expect.poll(async () => (await snapshot(page)).z, { timeout: 40_000 }).toBeLessThan(-40);
    const s = await snapshot(page);
    await shot(page, testInfo, "city-driving");
    await page.keyboard.up("KeyW");
    expect(s.cityBlocks).toBeGreaterThanOrEqual(FULL_CITY);
    expect(problems).toEqual([]);
  });

  test("steering off the road into the buildings: the car stops, it does not drive through", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await page.keyboard.down("KeyW");
    await page.keyboard.down("KeyA");
    await expect.poll(async () => (await snapshot(page)).hits, { timeout: 40_000 }).toBeGreaterThan(0);
    // Keep pushing for a while: the car must stay out of the block.
    await page.waitForTimeout(3000);
    const s = await snapshot(page);
    await shot(page, testInfo, "city-crash");
    await page.keyboard.up("KeyA");
    await page.keyboard.up("KeyW");
    expect(s.x).toBeGreaterThan(-14);
    expect(problems).toEqual([]);
  });

  test("looking right at a junction shows the cross street", async ({ page }, testInfo) => {
    await openGame(page);
    // Look right (C + D) from the start: the buildings and sidewalk on the driver's side.
    await page.keyboard.down("KeyC");
    await page.keyboard.down("KeyD");
    await page.waitForTimeout(900);
    await shot(page, testInfo, "city-look-right");
    await page.keyboard.up("KeyD");
    await page.keyboard.up("KeyC");
  });
});
