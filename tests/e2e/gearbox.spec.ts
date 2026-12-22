import { expect, test, type Page } from "@playwright/test";

/**
 * Manual gearbox from the keyboard: X shifts up, Z shifts down, and the first press switches
 * from the automatic gearbox to manual. R goes back to automatic.
 */

interface Snapshot {
  started: boolean;
  speed: number;
  gear: string;
  gearbox: "auto" | "manual";
  rpm: number;
  kmh: number;
  shiftDenied: boolean;
  ignition: "off" | "cranking" | "running";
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
  await expect.poll(async () => (await snapshot(page)).started).toBe(true);
  await page.waitForTimeout(300);
  return problems;
}

/** Press and release a key, holding it long enough for a slow (software-rendered) frame to see it. */
async function tap(page: Page, key: string): Promise<void> {
  await page.keyboard.down(key);
  await page.waitForTimeout(150);
  await page.keyboard.up(key);
}

test.describe("manual gearbox (X / Z)", () => {
  test("X goes manual in 1st, W pulls away, X / Z shift, R returns to automatic", async ({ page }) => {
    test.setTimeout(120_000);
    const problems = await openGame(page);

    // Automatic by default, in neutral at rest.
    let s = await snapshot(page);
    expect(s.gearbox).toBe("auto");
    expect(s.gear).toBe("N");

    // The first X switches to manual and selects 1st (it does not shift on top of that).
    await tap(page, "KeyX");
    await expect.poll(async () => (await snapshot(page)).gearbox).toBe("manual");
    expect((await snapshot(page)).gear).toBe("1");

    // Hold W: the engine cranks itself, then 1st pulls away and the revs climb with the speed.
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).ignition, { timeout: 20_000 }).toBe("running");
    // (1st runs out at 13 m/s, 47 km/h, on the limiter.)
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(6);
    s = await snapshot(page);
    expect(s.gear).toBe("1");
    expect(s.rpm).toBeGreaterThan(3000);
    expect(Math.abs(s.kmh - s.speed * 3.6)).toBeLessThan(15);
    const rpmIn1st = s.rpm;

    // X: 2nd. Same road speed, so the revs drop.
    await tap(page, "KeyX");
    await expect.poll(async () => (await snapshot(page)).gear).toBe("2");
    await expect.poll(async () => (await snapshot(page)).rpm, { timeout: 10_000 }).toBeLessThan(rpmIn1st);
    expect((await snapshot(page)).gearbox).toBe("manual");

    // 2nd keeps pulling. Lift off at 8 m/s or a little more.
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(8);
    await page.keyboard.up("KeyW");

    // Z: back to 1st (8 to 12 m/s is under the 8000 rpm a downshift may reach, 13.8 m/s). The revs rise.
    const rpmIn2nd = (await snapshot(page)).rpm;
    await tap(page, "KeyZ");
    await expect.poll(async () => (await snapshot(page)).gear).toBe("1");
    await expect.poll(async () => (await snapshot(page)).rpm, { timeout: 10_000 }).toBeGreaterThan(rpmIn2nd);

    // Z: neutral (no engine braking, so the car rolls on). Reverse is refused while it still rolls forward.
    await tap(page, "KeyZ");
    await expect.poll(async () => (await snapshot(page)).gear).toBe("N");
    expect((await snapshot(page)).speed).toBeGreaterThan(1.5);
    await tap(page, "KeyZ");
    await expect.poll(async () => (await snapshot(page)).shiftDenied).toBe(true);
    expect((await snapshot(page)).gear).toBe("N");

    // R: back on the road, automatic again, at rest in neutral.
    await tap(page, "KeyR");
    await expect.poll(async () => (await snapshot(page)).gearbox).toBe("auto");
    s = await snapshot(page);
    expect(s.gear).toBe("N");
    expect(s.speed).toBe(0);

    expect(problems).toEqual([]);
  });

  test("in neutral the throttle revs the engine but does not drive", async ({ page }) => {
    const problems = await openGame(page);
    // X: manual 1st, Z: neutral.
    await tap(page, "KeyX");
    await expect.poll(async () => (await snapshot(page)).gear).toBe("1");
    await tap(page, "KeyZ");
    await expect.poll(async () => (await snapshot(page)).gear).toBe("N");

    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).ignition, { timeout: 20_000 }).toBe("running");
    await expect.poll(async () => (await snapshot(page)).rpm, { timeout: 20_000 }).toBeGreaterThan(3000);
    const s = await snapshot(page);
    await page.keyboard.up("KeyW");
    expect(s.speed).toBe(0);
    expect(s.gearbox).toBe("manual");
    expect(problems).toEqual([]);
  });
});
