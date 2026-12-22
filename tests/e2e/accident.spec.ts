import { expect, test, type Page, type TestInfo } from "@playwright/test";

interface Snapshot {
  speed: number;
  slide: number;
  indicator: string;
  health: number;
  wrecked: boolean;
  crashes: number;
  hits: number;
  ignition: string;
  fuel: number;
  ground: string;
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

async function tap(page: Page, key: string): Promise<void> {
  await page.keyboard.down(key);
  await page.waitForTimeout(150);
  await page.keyboard.up(key);
}

// Software rendering runs the city at a few FPS, so every wait is for a state, not a time.
test.describe("skids, turn signals and crashes", () => {
  test("handbrake while steering makes the car slide sideways", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(12);
    await page.keyboard.up("KeyW");
    await page.keyboard.down("Space");
    await page.keyboard.down("KeyD");
    await expect.poll(async () => Math.abs((await snapshot(page)).slide), { timeout: 15_000 }).toBeGreaterThan(1);
    await shot(page, testInfo, "handbrake-skid");
    await page.keyboard.up("KeyD");
    await page.keyboard.up("Space");
    expect(problems).toEqual([]);
  });

  test("Q and E work the turn signals, shown on the dashboard", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await tap(page, "KeyQ");
    await expect.poll(async () => (await snapshot(page)).indicator).toBe("left");
    await shot(page, testInfo, "signal-left");
    await tap(page, "KeyE");
    await expect.poll(async () => (await snapshot(page)).indicator).toBe("right");
    await tap(page, "KeyE");
    await expect.poll(async () => (await snapshot(page)).indicator).toBe("off");
    expect(problems).toEqual([]);
  });

  test("crashing into a building costs health, and R repairs the car", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    expect((await snapshot(page)).health).toBe(100);
    // Full throttle and full left lock runs the car off the road into the buildings.
    await page.keyboard.down("KeyW");
    await page.keyboard.down("KeyA");
    await expect.poll(async () => (await snapshot(page)).crashes, { timeout: 40_000 }).toBeGreaterThan(0);
    await page.keyboard.up("KeyA");
    await page.keyboard.up("KeyW");
    const crashed = await snapshot(page);
    expect(crashed.health).toBeLessThan(100);
    await expect(page.locator("#health")).toContainText(/Health|WRECKED/);
    await shot(page, testInfo, "after-crash");

    await tap(page, "KeyR");
    await expect.poll(async () => (await snapshot(page)).health).toBe(100);
    await expect(page.locator("#health")).toHaveText("Health 100%");
    expect(problems).toEqual([]);
  });
  test("the engine starts off; I cranks it, fuel burns while driving, and I switches it off", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    const atStart = await snapshot(page);
    expect(atStart.ignition).toBe("off");
    expect(atStart.ground).toBe("asphalt");
    await expect(page.locator("#engine-notice")).toBeVisible();
    await tap(page, "KeyI");
    await expect.poll(async () => (await snapshot(page)).ignition, { timeout: 20_000 }).toBe("running");
    await expect(page.locator("#engine-notice")).toBeHidden();
    const fuelBefore = (await snapshot(page)).fuel;
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(8);
    await page.keyboard.up("KeyW");
    expect((await snapshot(page)).fuel).toBeLessThan(fuelBefore);
    await shot(page, testInfo, "engine-running");
    await tap(page, "KeyI");
    await expect.poll(async () => (await snapshot(page)).ignition).toBe("off");
    await expect(page.locator("#engine-notice")).toBeVisible();
    await shot(page, testInfo, "engine-off");
    expect(problems).toEqual([]);
  });
});
