import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { distanceToBorder, insideCity, RING_X, RING_Z, WALL_X, WALL_Z } from "../../src/world/CityLimits";

/**
 * The edge of the city: a solid wall just outside the ring road. All positions come from
 * CityLimits.ts, so the tests hold for any city size. `placeCar` (development builds only) stands
 * in for the long drive there.
 */

// Software rendering runs at 1 to 3 FPS and game time then runs slower than real time, so every
// wait is for a state, with a generous limit.
test.describe.configure({ timeout: 420_000 });

interface Snapshot {
  x: number;
  z: number;
  speed: number;
  health: number;
  hits: number;
  borderDistance: number;
  chasePhase: string;
  police: { x: number; z: number }[];
}

/** Kept up to date by the page on every frame, so nothing between two looks is missed. */
interface BorderLog {
  /** Closest the car's centre came to a wall. */
  minDistance: number;
  /** Game time so far, near enough: a frame advances the game by at most 0.25 s. */
  gameSeconds: number;
  /** The first frame in which the car had touched something solid. */
  firstHit: { borderDistance: number; health: number } | null;
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot() as unknown as Snapshot;
  });
}

async function borderLog(page: Page): Promise<BorderLog> {
  return page.evaluate(() => (window as unknown as { __BORDER_LOG__: BorderLog }).__BORDER_LOG__);
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

async function openGame(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  await page.goto("/");
  await page.click("#start-keyboard");
  return problems;
}

/** Put the car there, stopped and with full health, and start a new log. */
async function startAt(page: Page, x: number, z: number, heading: number): Promise<void> {
  await page.evaluate(
    ([px, pz, h]) => {
      const debug = window.__ESCAPE_DEBUG__;
      if (!debug) throw new Error("debug hook missing");
      debug.placeCar(px, pz, h);
      debug.setHealth(100);
      const hitsBefore = debug.snapshot().hits;
      const log: BorderLog = { minDistance: Infinity, gameSeconds: 0, firstHit: null };
      const holder = window as unknown as { __BORDER_LOG__: BorderLog };
      holder.__BORDER_LOG__ = log;
      let last: number | null = null;
      const look = (now: number): void => {
        // A newer log has taken over.
        if (holder.__BORDER_LOG__ !== log) return;
        if (last !== null) log.gameSeconds += Math.min(0.25, (now - last) / 1000);
        last = now;
        const s = debug.snapshot();
        log.minDistance = Math.min(log.minDistance, s.borderDistance);
        if (!log.firstHit && s.hits > hitsBefore) log.firstHit = { borderDistance: s.borderDistance, health: s.health };
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    },
    [x, z, heading] as const,
  );
}

/** Hold W until the car hits something, and then keep pushing for a few seconds of game time. */
async function driveIntoTheWall(page: Page): Promise<BorderLog> {
  await page.keyboard.down("KeyW");
  await expect.poll(async () => (await borderLog(page)).firstHit !== null, { timeout: 120_000 }).toBe(true);
  const since = (await borderLog(page)).gameSeconds;
  await expect.poll(async () => (await borderLog(page)).gameSeconds - since, { timeout: 60_000 }).toBeGreaterThan(3);
  const log = await borderLog(page);
  await page.keyboard.up("KeyW");
  return log;
}

/** The car hit the wall itself (nothing before it), lost health, and never got through. */
function expectStoppedByWall(log: BorderLog): void {
  // The car is 4 m long, so its centre is 2 m (nose first) or a little less (at an angle) away.
  expect(log.firstHit?.borderDistance).toBeLessThan(4);
  expect(log.firstHit?.health).toBeLessThan(100);
  expect(log.minDistance).toBeGreaterThan(0.5);
}

async function mapColours(page: Page): Promise<number> {
  return page.locator("#minimap canvas").first().evaluate((node) => {
    const source = node as HTMLCanvasElement;
    const ctx = source.getContext("2d");
    if (!ctx || source.width === 0 || source.height === 0) return 0;
    const pixels = new Uint32Array(ctx.getImageData(0, 0, source.width, source.height).data.buffer);
    return new Set(pixels).size;
  });
}

// Police and traffic stay off here (the config's default).
test.describe("city border", () => {
  // A 35 m run-up in the left lane of the street that meets the ring road, straight at the wall.
  // Heading 0 faces -Z and turns clockwise.
  const RUN_UP = 35;
  const SIDES = [
    { side: "north", x: -1.75, z: -(RING_Z - RUN_UP), heading: 0 },
    { side: "east", x: RING_X - RUN_UP, z: 48.25, heading: Math.PI / 2 },
    { side: "south", x: 1.75, z: RING_Z - RUN_UP, heading: Math.PI },
    { side: "west", x: -(RING_X - RUN_UP), z: 51.75, heading: -Math.PI / 2 },
  ] as const;

  for (const { side, x, z, heading } of SIDES) {
    test(`the ${side} wall stops the car inside the city and costs health`, async ({ page }, testInfo) => {
      const problems = await openGame(page);
      await startAt(page, x, z, heading);
      const log = await driveIntoTheWall(page);
      expectStoppedByWall(log);

      const s = await snapshot(page);
      expect(insideCity(s.x, s.z)).toBe(true);
      // The game measures the distance to the same wall as CityLimits.
      expect(s.borderDistance).toBeCloseTo(distanceToBorder(s.x, s.z), 3);
      // Still at this wall, stopped, and in line with the run-up: it was not thrown somewhere else.
      expect(s.borderDistance).toBeLessThan(6);
      expect(Math.abs(s.speed)).toBeLessThan(1.5);
      expect(Math.sign(heading === 0 || heading === Math.PI ? s.z : s.x)).toBe(side === "south" || side === "east" ? 1 : -1);
      await shot(page, testInfo, `wall-${side}`);
      expect(problems).toEqual([]);
    });
  }

  test("a corner holds too: neither wall lets the car through", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    // Across the ring road's corner junction, diagonally at the point where the two walls meet.
    await startAt(page, RING_X - 4, RING_Z - 4, (3 * Math.PI) / 4);
    const log = await driveIntoTheWall(page);
    expectStoppedByWall(log);
    const s = await snapshot(page);
    expect(insideCity(s.x, s.z)).toBe(true);
    expect(WALL_X - s.x).toBeLessThan(8);
    expect(WALL_Z - s.z).toBeLessThan(8);
    await shot(page, testInfo, "wall-corner");
    expect(problems).toEqual([]);
  });

  test("the minimap still works at the border", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    const map = page.locator("#minimap");
    await startAt(page, RING_X - 1.75, 0, 0);
    await expect.poll(async () => (await borderLog(page)).gameSeconds, { timeout: 60_000 }).toBeGreaterThan(1);
    await expect(map).toBeVisible();
    // Streets and blocks are drawn, not an empty map.
    await expect.poll(() => mapColours(page), { timeout: 30_000 }).toBeGreaterThan(3);
    await shot(page, testInfo, "minimap-border");

    // At the corner the map is another one, and following the car still works.
    const picture = (): Promise<string> =>
      map.locator("canvas").first().evaluate((node) => (node as HTMLCanvasElement).toDataURL());
    const before = await picture();
    await startAt(page, RING_X - 1.75, RING_Z - 30, Math.PI);
    await expect.poll(async () => (await picture()) !== before, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => mapColours(page), { timeout: 30_000 }).toBeGreaterThan(3);
    await expect(page.locator("#minimap-speed")).toHaveText("0 km/h");
    await shot(page, testInfo, "minimap-corner");
    expect(problems).toEqual([]);
  });
});

test.describe("police at the border", () => {
  // Police on, civilian traffic off.
  test.use({ storageState: { cookies: [], origins: [] } });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("escape.traffic", "off"));
  });

  test("ten police cars find places inside the wall, also in a corner of the city", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await page.evaluate(() => window.__ESCAPE_DEBUG__?.setLevel(9));
    // Along the ring road, away from the corner.
    await startAt(page, RING_X - 1.75, RING_Z - 30, 0);
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).police.length, { timeout: 120_000 }).toBe(10);
    await page.keyboard.up("KeyW");

    const since = (await borderLog(page)).gameSeconds;
    const misplaced: string[] = [];
    let looks = 0;
    await expect
      .poll(async () => {
        const s = await snapshot(page);
        for (const p of s.police) {
          // Around the player, not left at the origin because no place was found.
          const near = Math.hypot(p.x - s.x, p.z - s.z) < 600;
          if (!near || !insideCity(p.x, p.z)) misplaced.push(`${p.x}, ${p.z} (player at ${s.x}, ${s.z})`);
        }
        looks += 1;
        return (await borderLog(page)).gameSeconds - since;
      }, { timeout: 120_000 })
      .toBeGreaterThan(8);
    expect(looks).toBeGreaterThan(1);
    expect(misplaced).toEqual([]);
    await shot(page, testInfo, "police-at-the-border");
    expect(problems).toEqual([]);
  });
});
