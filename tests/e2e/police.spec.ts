import { expect, test, type Page, type TestInfo } from "@playwright/test";

/**
 * The police chase itself: it starts, the cars hunt the player and ram it, and the police box
 * points at the nearest one. Levels, cool-down and busts are in chase-levels.spec.ts.
 */

// The config switches police and civilian traffic off for the other specs; here the police are on.
test.use({ storageState: { cookies: [], origins: [] } });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("escape.traffic", "off"));
});

// Software rendering runs at a few FPS and game time then runs slower than real time, so every
// wait is for a state, with a generous limit.
test.describe.configure({ timeout: 300_000 });

interface Snapshot {
  x: number;
  z: number;
  heading: number;
  speed: number;
  health: number;
  rams: number;
  level: number;
  chasePhase: string;
  policeCount: number;
  police: { x: number; z: number; speed: number; role: string; mode: string; health: number }[];
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot() as unknown as Snapshot;
  });
}

const nearest = (s: Snapshot): number => Math.min(...s.police.map((p) => Math.hypot(p.x - s.x, p.z - s.z)));

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** Start with the keyboard and drive until the chase begins. `first` is the first frame with police. */
async function startChase(page: Page): Promise<{ problems: string[]; first: Snapshot }> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  await page.goto("/");
  await page.click("#start-keyboard");
  const before = await snapshot(page);
  expect(before.police).toHaveLength(0);
  expect(before.chasePhase).toBe("free");
  await expect(page.locator("#police-box")).toBeHidden();

  await page.keyboard.down("KeyW");
  // Checked on every frame inside the page, so this really is the first frame of the chase.
  const handle = await page.waitForFunction(
    () => {
      const s = window.__ESCAPE_DEBUG__?.snapshot();
      return s && s.police.length > 0 ? s : null;
    },
    undefined,
    { timeout: 120_000 },
  );
  const first = (await handle.jsonValue()) as unknown as Snapshot;
  await page.keyboard.up("KeyW");
  return { problems, first };
}

test.describe("police chase", () => {
  test("two police cars with different roles start chasing once the player drives off", async ({ page }, testInfo) => {
    const { problems, first } = await startChase(page);
    expect(first.police).toHaveLength(2);
    expect(new Set(first.police.map((p) => p.role)).size).toBe(2);
    expect(first.policeCount).toBe(2);
    expect(first.level).toBe(1);
    expect(first.chasePhase).toBe("chase");
    // They come from a distance, not out of thin air beside the player.
    expect(nearest(first)).toBeGreaterThan(50);

    await expect(page.locator("#police-box")).toBeVisible();
    await expect(page.locator("#police-distance")).toHaveText(/^POLICE \d+ m$/);
    await expect(page.locator("#chase-level")).toHaveText("LEVEL 1 · 2 POLICE");
    await expect(page.locator("#chase-banner")).toBeHidden();
    await shot(page, testInfo, "chase-start");
    expect(problems).toEqual([]);
  });

  test("the police box gives the distance and direction of the nearest police car", async ({ page }, testInfo) => {
    const { problems } = await startChase(page);

    // State and page are read in one go, between two frames, so they belong to the same moment.
    const errors = (): Promise<{ metres: number; radians: number }> =>
      page.evaluate(() => {
        const s = window.__ESCAPE_DEBUG__?.snapshot();
        const arrow = document.getElementById("police-arrow");
        const label = document.getElementById("police-distance");
        if (!s || !arrow || !label) throw new Error("police box or debug hook missing");
        const working = s.police
          .filter((p) => p.health > 0)
          .map((p) => ({ dx: p.x - s.x, dz: p.z - s.z, d: Math.hypot(p.x - s.x, p.z - s.z) }))
          .sort((a, b) => a.d - b.d);
        const target = working[0];
        const metres = Number(/(\d+) m/.exec(label.textContent ?? "")?.[1] ?? NaN);
        if (!target || !Number.isFinite(metres)) return { metres: 999, radians: 999 };
        // Heading 0 faces -Z and turns clockwise; the arrow points up when the car is straight ahead.
        const bearing = Math.atan2(target.dx, -target.dz) - s.heading;
        const matrix = new DOMMatrix(getComputedStyle(arrow).transform);
        const shown = Math.atan2(matrix.b, matrix.a);
        const difference = bearing - shown;
        return {
          metres: Math.abs(metres - target.d),
          radians: Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference))),
        };
      });

    const check = async (): Promise<void> => {
      await expect
        .poll(async () => {
          const e = await errors();
          return e.metres <= 2 && e.radians <= 0.1 ? "matches" : `off by ${e.metres} m, ${e.radians} rad`;
        }, { timeout: 30_000 })
        .toBe("matches");
    };
    await check();

    // Turn the car a quarter to the right on the spot: the arrow must follow the car's heading.
    await page.evaluate(() => {
      const debug = window.__ESCAPE_DEBUG__;
      if (!debug) throw new Error("debug hook missing");
      const s = debug.snapshot();
      debug.placeCar(s.x, s.z, s.heading + Math.PI / 2);
    });
    await check();
    await shot(page, testInfo, "police-direction");
    expect(problems).toEqual([]);
  });

  test("they reach the player, ram the car and cost it health", async ({ page }, testInfo) => {
    const { problems, first } = await startChase(page);
    expect(first.rams).toBe(0);
    await expect.poll(async () => nearest(await snapshot(page)), { timeout: 120_000 }).toBeLessThan(15);
    await shot(page, testInfo, "police-close");
    await expect.poll(async () => (await snapshot(page)).rams, { timeout: 120_000 }).toBeGreaterThan(0);
    await expect.poll(async () => (await snapshot(page)).health, { timeout: 60_000 }).toBeLessThan(100);
    await shot(page, testInfo, "rammed");
    expect(problems).toEqual([]);
  });

  test("R resets the car and calls off the chase until the player drives again", async ({ page }, testInfo) => {
    const { problems } = await startChase(page);
    await page.keyboard.press("KeyR", { delay: 150 });
    await expect.poll(async () => (await snapshot(page)).police.length, { timeout: 30_000 }).toBe(0);
    await expect(page.locator("#police-box")).toBeHidden();
    const s = await snapshot(page);
    expect(s.health).toBe(100);
    expect(s.chasePhase).toBe("free");
    expect(s.level).toBe(1);
    expect(s.policeCount).toBe(2);
    await shot(page, testInfo, "chase-called-off");

    // Driving off again brings them back.
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).police.length, { timeout: 120_000 }).toBe(2);
    await page.keyboard.up("KeyW");
    expect(problems).toEqual([]);
  });
});
