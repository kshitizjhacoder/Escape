import { expect, test, type Page, type TestInfo } from "@playwright/test";

interface Snapshot {
  speed: number;
  headlights: boolean;
  horn: boolean;
  night: boolean;
  gear: string;
  kmh: number;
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
  await page.click("#start-keyboard");
  await page.waitForTimeout(400);
  return problems;
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** Press and release a key, holding it long enough for a slow (software-rendered) frame to see it. */
async function tap(page: Page, key: string): Promise<void> {
  await page.keyboard.down(key);
  await page.waitForTimeout(150);
  await page.keyboard.up(key);
}

test.describe("dashboard, lights and horn", () => {
  test("the display shows N at rest, then gear and km/h while driving", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await expect.poll(async () => (await snapshot(page)).gear).toBe("N");
    await shot(page, testInfo, "dashboard-rest");

    await page.keyboard.down("KeyW");
    // Software rendering runs this scene at a few FPS, so wait for speed, not time.
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 20_000 }).toBeGreaterThan(8);
    const s = await snapshot(page);
    expect(Number(s.gear)).toBeGreaterThanOrEqual(2);
    expect(Math.abs(s.kmh - s.speed * 3.6)).toBeLessThan(15);
    await shot(page, testInfo, "dashboard-driving");
    await page.keyboard.up("KeyW");
    expect(problems).toEqual([]);
  });

  test("L switches the headlights, N switches to night with the headlights on", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    expect((await snapshot(page)).headlights).toBe(false);
    await tap(page, "KeyL");
    await expect.poll(async () => (await snapshot(page)).headlights).toBe(true);
    await tap(page, "KeyL");
    await expect.poll(async () => (await snapshot(page)).headlights).toBe(false);

    await tap(page, "KeyN");
    await expect.poll(async () => (await snapshot(page)).night).toBe(true);
    expect((await snapshot(page)).headlights).toBe(true);
    await page.waitForTimeout(800);
    await shot(page, testInfo, "night-headlights");

    await tap(page, "KeyN");
    await expect.poll(async () => (await snapshot(page)).night).toBe(false);
    expect(problems).toEqual([]);
  });

  test("the horn sounds while H is held", async ({ page }) => {
    const problems = await openGame(page);
    await page.keyboard.down("KeyH");
    await expect.poll(async () => (await snapshot(page)).horn).toBe(true);
    await page.keyboard.up("KeyH");
    await expect.poll(async () => (await snapshot(page)).horn).toBe(false);
    expect(problems).toEqual([]);
  });
});
