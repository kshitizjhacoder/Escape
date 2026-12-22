import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { GameConfig } from "../../src/core/GameConfig";

// The sunny, colourful look: blue sky with sun and clouds, sun shadows, colourful city, haze.
// SwiftShader draws the city at a few FPS, so everything is polled on the debug snapshot.

interface Snapshot {
  z: number;
  night: boolean;
  cityBlocks: number;
  drawCalls: number;
  triangles: number;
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
  await expect.poll(async () => (await snapshot(page)).cityBlocks, { timeout: 20_000 }).toBe(FULL_CITY);
  // Wait until a frame has been drawn with the whole city (draw calls are counted per frame).
  await expect.poll(async () => (await snapshot(page)).drawCalls, { timeout: 20_000 }).toBeGreaterThan(20);
  return problems;
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

const FULL_CITY = (2 * GameConfig.world.blockRadius + 1) ** 2;
// The same budget as city.spec: at most seven meshes per block, plus the street pattern, the sky
// dome and the clouds. Shadow depth passes are not counted by renderer.info.
const DRAW_CALL_BUDGET = FULL_CITY * 7 + 40;

test.describe("sunny look", () => {
  test("day at the start: blue sky, sun, colourful city, within the draw-call budget", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    const s = await snapshot(page);
    expect(s.night).toBe(false);
    expect(s.drawCalls).toBeLessThan(DRAW_CALL_BUDGET);
    console.log(`[look] day: ${s.drawCalls} draw calls, ${s.triangles} triangles`);
    testInfo.annotations.push({ type: "render", description: `${s.drawCalls} draw calls, ${s.triangles} triangles` });
    await shot(page, testInfo, "look-day-start");
    expect(problems).toEqual([]);
  });

  test("day, looking down the street while driving", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).z, { timeout: 40_000 }).toBeLessThan(-30);
    await page.keyboard.up("KeyW");
    const s = await snapshot(page);
    expect(s.drawCalls).toBeLessThan(DRAW_CALL_BUDGET);
    await shot(page, testInfo, "look-day-street");
    expect(problems).toEqual([]);
  });

  test("night (N) switches to a dark starry sky and back to day", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await page.keyboard.press("KeyN");
    await expect.poll(async () => (await snapshot(page)).night, { timeout: 10_000 }).toBe(true);
    // Let at least one frame draw with the night look.
    const before = (await snapshot(page)).drawCalls;
    expect(before).toBeLessThan(DRAW_CALL_BUDGET);
    await shot(page, testInfo, "look-night");
    await page.keyboard.press("KeyN");
    await expect.poll(async () => (await snapshot(page)).night, { timeout: 10_000 }).toBe(false);
    await shot(page, testInfo, "look-day-again");
    expect(problems).toEqual([]);
  });
});
