import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { BLOCK } from "../../src/world/CityLayout";
import { RING_X } from "../../src/world/CityLimits";

/**
 * The rules of the chase: leave the police behind and stay hidden for the cool-down to escape and
 * go up a level (one more police car, full tank, repaired car); run out of fuel or wreck the car
 * and it is a bust, which R retries on the same level.
 *
 * `placeCar`, `setFuel`, `setHealth` and `setLevel` (development builds only) stand in for minutes of driving.
 */

// The config switches police and civilian traffic off for the other specs; here the police are on.
test.use({ storageState: { cookies: [], origins: [] } });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("escape.traffic", "off"));
});

// Software rendering runs at 1 to 3 FPS and game time then runs up to four times slower than real
// time (12 s of cool-down can take a minute), so every wait is for a state, with a generous limit.
test.describe.configure({ timeout: 420_000 });
const SLOW = 180_000;

/** A street far from the start (x = 0), where the police do not come within a cool-down, but inside the border. */
const FAR_X = Math.min(1500, RING_X - BLOCK);

type Phase = "free" | "chase" | "cooldown" | "escaped" | "busted";

interface Snapshot {
  x: number;
  z: number;
  speed: number;
  health: number;
  wrecked: boolean;
  fuel: number;
  rams: number;
  level: number;
  chasePhase: Phase;
  cooldownLeft: number;
  policeCount: number;
  searching: boolean;
  police: { x: number; z: number; role: string; health: number }[];
}

/** What the page and the game showed on the first frame of a phase. */
interface Entry {
  phase: Phase;
  level: number;
  police: number;
  policeCount: number;
  health: number;
  fuel: number;
  cooldownLeft: number;
  banner: string;
}

/** Filled in by the page on every frame, so short phases ("escaped" lasts 4 s) are never missed. */
interface Recorder {
  entries: Entry[];
  /** Game time so far, near enough: a frame advances the game by at most 0.25 s. */
  gameSeconds: number;
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot() as unknown as Snapshot;
  });
}

async function recorder(page: Page): Promise<Recorder> {
  return page.evaluate(() => (window as unknown as { __CHASE_LOG__: Recorder }).__CHASE_LOG__);
}

async function placeCar(page: Page, x: number, z: number): Promise<void> {
  await page.evaluate(([px, pz]) => window.__ESCAPE_DEBUG__?.placeCar(px, pz, 0), [x, z] as const);
}

async function setFuel(page: Page, fraction: number): Promise<void> {
  await page.evaluate((f) => window.__ESCAPE_DEBUG__?.setFuel(f), fraction);
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** Start with the keyboard and record every change of phase from here on. */
async function openGame(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  await page.goto("/");
  await page.click("#start-keyboard");
  await page.evaluate(() => {
    const log: Recorder = { entries: [], gameSeconds: 0 };
    (window as unknown as { __CHASE_LOG__: Recorder }).__CHASE_LOG__ = log;
    let last: number | null = null;
    const look = (now: number): void => {
      if (last !== null) log.gameSeconds += Math.min(0.25, (now - last) / 1000);
      last = now;
      const s = window.__ESCAPE_DEBUG__?.snapshot() as unknown as Snapshot | undefined;
      const previous = log.entries[log.entries.length - 1];
      if (s && (!previous || previous.phase !== s.chasePhase || previous.level !== s.level)) {
        const banner = document.getElementById("chase-banner");
        log.entries.push({
          phase: s.chasePhase,
          level: s.level,
          police: s.police.length,
          policeCount: s.policeCount,
          health: s.health,
          fuel: s.fuel,
          cooldownLeft: s.cooldownLeft,
          banner: banner && banner.getClientRects().length > 0 ? (banner.textContent ?? "") : "",
        });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return problems;
}

/** Wait for this phase on this level. The level guards against a later chase passing for this one. */
async function expectPhase(page: Page, phase: Phase, level: number): Promise<void> {
  await expect
    .poll(async () => {
      const s = await snapshot(page);
      return `${s.chasePhase}, level ${s.level}`;
    }, { timeout: SLOW, intervals: [100, 250, 500] })
    .toBe(`${phase}, level ${level}`);
}

/** Drive off until the police come, and check how many there are. */
async function startChase(page: Page, level: number, cars: number): Promise<void> {
  await page.keyboard.down("KeyW");
  await expectPhase(page, "chase", level);
  await page.keyboard.up("KeyW");
  const s = await snapshot(page);
  expect(s.police).toHaveLength(cars);
  expect(s.policeCount).toBe(cars);
  await expect(page.locator("#chase-level")).toHaveText(`LEVEL ${level} · ${cars} POLICE`);
}

/** Let the police come close (they cannot lose a player they never met), then get far away. */
async function leavePoliceBehind(page: Page, level: number, x: number): Promise<void> {
  await expect
    .poll(async () => {
      const s = await snapshot(page);
      return Math.min(...s.police.map((p) => Math.hypot(p.x - s.x, p.z - s.z)));
    }, { timeout: SLOW })
    .toBeLessThan(45);
  // The left lane of the street at `x`, in the middle of a block.
  await placeCar(page, x - 1.75, 0);
  await expectPhase(page, "cooldown", level);
}

/** Put the car on the street just next to a police car that still drives. */
async function placeNextToPolice(page: Page): Promise<void> {
  const unit = (await snapshot(page)).police.find((p) => p.health > 0);
  if (!unit) throw new Error("no working police car left");
  const streetX = Math.round(unit.x / 100) * 100;
  const streetZ = Math.round((unit.z - 50) / 100) * 100 + 50;
  if (Math.abs(unit.x - streetX) <= Math.abs(unit.z - streetZ)) {
    await placeCar(page, streetX - 1.75, unit.z + 15);
  } else {
    await placeCar(page, unit.x + 15, streetZ - 1.75);
  }
}

test.describe("chase levels", () => {
  test("leaving the police behind starts the cool-down, and being found again cancels it", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await startChase(page, 1, 2);
    await expect(page.locator("#chase-cooldown")).toBeHidden();

    // Timing sensitive: from here to "chase" again must take less than the 12 s of cool-down.
    await leavePoliceBehind(page, 1, FAR_X);
    const cooling = await page.evaluate(() => {
      const s = window.__ESCAPE_DEBUG__?.snapshot() as unknown as Snapshot;
      const box = document.getElementById("chase-cooldown");
      return {
        phase: s.chasePhase,
        left: s.cooldownLeft,
        searching: s.searching,
        shown: Boolean(box && box.getClientRects().length > 0),
        text: (box?.textContent ?? "").trim(),
      };
    });
    expect(cooling.phase).toBe("cooldown");
    expect(cooling.searching).toBe(true);
    expect(cooling.shown).toBe(true);
    expect(cooling.text).toMatch(/^COOL DOWN \d+ s$/);
    expect(Math.abs(Number(/\d+/.exec(cooling.text)?.[0]) - cooling.left)).toBeLessThanOrEqual(1);
    // It counts down.
    await expect
      .poll(async () => {
        const s = await snapshot(page);
        return s.chasePhase === "cooldown" && s.cooldownLeft < cooling.left;
      }, { timeout: 30_000, intervals: [100, 250] })
      .toBe(true);

    // Back in their arms. A car that was inside a block may miss the player, so try until found.
    await expect
      .poll(async () => {
        const s = await snapshot(page);
        if (s.chasePhase === "cooldown") await placeNextToPolice(page);
        return `${s.chasePhase}, level ${s.level}, ${s.police.length} cars`;
      }, { timeout: SLOW, intervals: [250, 500] })
      .toBe("chase, level 1, 2 cars");
    await expect(page.locator("#chase-cooldown")).toBeHidden();
    await shot(page, testInfo, "found-again");

    const { entries } = await recorder(page);
    const cooldown = entries.find((e) => e.phase === "cooldown");
    // First frame of it: 12 s on level 1, less one frame (0.25 s) at most.
    expect(cooldown?.cooldownLeft).toBeGreaterThan(11);
    expect(cooldown?.cooldownLeft).toBeLessThanOrEqual(12);
    expect(entries.map((e) => e.phase)).not.toContain("escaped");
    expect(problems).toEqual([]);
  });

  test("an escape goes up a level, repairs and refuels the car, and three cars come next; R keeps the level", async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    const problems = await openGame(page);
    await startChase(page, 1, 2);

    // Something to repair and refuel: a ram, and a third of a tank.
    await expect.poll(async () => (await snapshot(page)).health, { timeout: SLOW }).toBeLessThan(100);
    await setFuel(page, 0.3);
    await leavePoliceBehind(page, 1, FAR_X);
    const hidden = await snapshot(page);
    expect(hidden.health).toBeLessThan(100);
    expect(hidden.fuel).toBeLessThanOrEqual(0.3);
    await shot(page, testInfo, "cool-down");

    await expect
      .poll(async () => (await snapshot(page)).level, { timeout: SLOW, intervals: [100, 250] })
      .toBe(2);
    // Taken as soon as possible, but the banner may already be gone; the recorder has seen it.
    await shot(page, testInfo, "escaped");
    let log = (await recorder(page)).entries;
    const escaped = log.find((e) => e.level === 2);
    expect(escaped).toBeDefined();
    expect(escaped?.phase).toBe("escaped");
    expect(escaped?.banner).toContain("ESCAPED! LEVEL 2");
    expect(escaped?.health).toBe(100);
    expect(escaped?.fuel).toBeGreaterThan(0.99);
    expect(escaped?.police).toBe(0);
    expect(escaped?.policeCount).toBe(3);
    expect(log[log.indexOf(escaped as Entry) - 1]?.phase).toBe("cooldown");

    // The banner goes away by itself, and nobody comes while the car stands still.
    await expectPhase(page, "free", 2);
    await expect(page.locator("#chase-banner")).toBeHidden();
    await expect(page.locator("#chase-level")).toHaveText("LEVEL 2 · 3 POLICE");
    expect((await snapshot(page)).police).toHaveLength(0);

    await startChase(page, 2, 3);
    await shot(page, testInfo, "level-2-chase");

    // The cool-down is longer on level 2. Then out of fuel in the chase: a bust.
    await leavePoliceBehind(page, 2, -FAR_X);
    log = (await recorder(page)).entries;
    const longer = log.find((e) => e.phase === "cooldown" && e.level === 2);
    expect(longer?.cooldownLeft).toBeGreaterThan(13);
    expect(longer?.cooldownLeft).toBeLessThanOrEqual(14);
    await setFuel(page, 0);
    await expectPhase(page, "busted", 2);
    await shot(page, testInfo, "level-2-busted");

    // R: level 2 again, still with three cars.
    await page.keyboard.press("KeyR", { delay: 150 });
    await expectPhase(page, "free", 2);
    const retry = await snapshot(page);
    expect(retry.police).toHaveLength(0);
    expect(retry.policeCount).toBe(3);
    expect(retry.fuel).toBeGreaterThan(0.99);
    await startChase(page, 2, 3);
    expect(problems).toEqual([]);
  });

  test("running out of fuel in a chase is a bust until R", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await startChase(page, 1, 2);
    await setFuel(page, 0);
    await expectPhase(page, "busted", 1);
    const banner = page.locator("#chase-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("BUSTED · press R");
    await expect(banner).toContainText("Out of fuel");
    await shot(page, testInfo, "busted-fuel");

    // Unlike "escaped" (4 s) it does not end by itself, nor by pressing the throttle.
    const since = (await recorder(page)).gameSeconds;
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await recorder(page)).gameSeconds - since, { timeout: 60_000 }).toBeGreaterThan(6);
    await page.keyboard.up("KeyW");
    await expect(banner).toBeVisible();
    const { entries } = await recorder(page);
    expect(entries[entries.length - 1]?.phase).toBe("busted");

    await page.keyboard.press("KeyR", { delay: 150 });
    await expectPhase(page, "free", 1);
    await expect(banner).toBeHidden();
    const s = await snapshot(page);
    expect(s.fuel).toBeGreaterThan(0.99);
    expect(s.police).toHaveLength(0);
    expect(s.policeCount).toBe(2);
    expect(problems).toEqual([]);
  });

  test("running out of fuel without police around is not a bust", async ({ page }) => {
    const problems = await openGame(page);
    await setFuel(page, 0);
    const since = (await recorder(page)).gameSeconds;
    await expect.poll(async () => (await recorder(page)).gameSeconds - since, { timeout: 60_000 }).toBeGreaterThan(2);
    const s = await snapshot(page);
    expect(s.fuel).toBe(0);
    expect(s.chasePhase).toBe("free");
    await expect(page.locator("#chase-banner")).toBeHidden();
    expect(problems).toEqual([]);
  });

  test("wrecking the car in a chase is a bust, and R repairs it", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await startChase(page, 1, 2);
    // Nearly wrecked, so a ram or two finish it.
    await page.evaluate(() => window.__ESCAPE_DEBUG__?.setHealth(5));
    expect((await snapshot(page)).wrecked).toBe(false);
    await expect.poll(async () => (await snapshot(page)).wrecked, { timeout: SLOW }).toBe(true);
    await expectPhase(page, "busted", 1);
    const s = await snapshot(page);
    expect(s.rams).toBeGreaterThan(0);
    expect(s.fuel).toBeGreaterThan(0);
    const banner = page.locator("#chase-banner");
    await expect(banner).toContainText("BUSTED · press R");
    await expect(banner).toContainText("Car wrecked");
    await shot(page, testInfo, "busted-wrecked");

    await page.keyboard.press("KeyR", { delay: 150 });
    await expectPhase(page, "free", 1);
    await expect(banner).toBeHidden();
    const after = await snapshot(page);
    expect(after.health).toBe(100);
    expect(after.wrecked).toBe(false);
    expect(after.policeCount).toBe(2);
    expect(problems).toEqual([]);
  });

  for (const level of [9, 12]) {
    test(`level ${level} has ten police cars, the most there are`, async ({ page }, testInfo) => {
      const problems = await openGame(page);
      await page.evaluate((n) => window.__ESCAPE_DEBUG__?.setLevel(n), level);
      await expect(page.locator("#chase-level")).toHaveText(`LEVEL ${level} · 10 POLICE`);
      await expectPhase(page, "free", level);
      await startChase(page, level, 10);
      await shot(page, testInfo, `level-${level}-chase`);

      // R retries it with the same ten.
      await page.keyboard.press("KeyR", { delay: 150 });
      await expectPhase(page, "free", level);
      const s = await snapshot(page);
      expect(s.police).toHaveLength(0);
      expect(s.policeCount).toBe(10);
      expect(problems).toEqual([]);
    });
  }
});
