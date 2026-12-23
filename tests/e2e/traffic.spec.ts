import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { TRAFFIC_DESIGNS } from "../../src/traffic/TrafficDesigns";
import { BLOCK } from "../../src/world/CityLayout";
import { insideCity, RING_X, RING_Z } from "../../src/world/CityLimits";

/**
 * Civilian traffic: a crowd of cars of ten designs around the player, driving on the left without
 * running into each other, and crashing when the player hits them.
 */

// The config switches police and traffic off for the other specs. An empty state switches both on;
// each group below then switches off what it does not need.
test.use({ storageState: { cookies: [], origins: [] } });

// Software rendering runs at 1 to 3 FPS (less with all these cars) and game time then runs slower
// than real time, so every wait is for a state, with a generous limit.
test.describe.configure({ timeout: 420_000 });
const SLOW = 180_000;

interface Civilian {
  x: number;
  z: number;
  speed: number;
  design: number;
  crashed: boolean;
}

interface Snapshot {
  x: number;
  z: number;
  speed: number;
  health: number;
  hits: number;
  rams: number;
  level: number;
  chasePhase: string;
  policeCount: number;
  minimapPolice: number;
  police: { x: number; z: number }[];
  traffic: Civilian[];
  trafficHits: number;
}

/** Collected by the page on every frame. */
interface TrafficLog {
  /** Game time so far, near enough: a frame advances the game by at most 0.25 s. */
  gameSeconds: number;
  designs: number[];
  /** Car-frames of a car driving along a street (away from junctions), and how many kept left. */
  driving: number;
  onTheLeft: number;
  /** The cars seen driving, by index, and those seen going each way: -Z, +Z, -X, +X. */
  drivers: number[];
  ways: [number, number, number, number];
  /** Pairs of cars compared, and the first few that were inside each other. */
  pairs: number;
  overlaps: string[];
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot() as unknown as Snapshot;
  });
}

async function trafficLog(page: Page): Promise<TrafficLog> {
  return page.evaluate(() => (window as unknown as { __TRAFFIC_LOG__: TrafficLog }).__TRAFFIC_LOG__);
}

async function placeCar(page: Page, x: number, z: number, heading = 0): Promise<void> {
  await page.evaluate(([px, pz, h]) => window.__ESCAPE_DEBUG__?.placeCar(px, pz, h), [x, z, heading] as const);
}

const away = (s: Snapshot, c: { x: number; z: number }): number => Math.hypot(c.x - s.x, c.z - s.z);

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
  await startLog(page);
  return problems;
}

/** Look at every civilian car on every frame from here on. */
async function startLog(page: Page): Promise<void> {
  await page.evaluate(
    ({ lengths, widths, block }) => {
      const debug = window.__ESCAPE_DEBUG__;
      if (!debug) throw new Error("debug hook missing (is this a dev build?)");
      const log: TrafficLog = {
        gameSeconds: 0,
        designs: [],
        driving: 0,
        onTheLeft: 0,
        drivers: [],
        ways: [0, 0, 0, 0],
        pairs: 0,
        overlaps: [],
      };
      (window as unknown as { __TRAFFIC_LOG__: TrafficLog }).__TRAFFIC_LOG__ = log;
      const designs = new Set<number>();
      const drivers = new Set<number>();
      let last: number | null = null;
      let previous: Civilian[] = [];
      /** Signed distance to the nearest street centre line along Z (x = k × block) or X (half a block off). */
      const offX = (x: number): number => x - Math.round(x / block) * block;
      const offZ = (z: number): number => offX(z - block / 2);
      const JUNCTION = 15;

      const look = (now: number): void => {
        if (last !== null) log.gameSeconds += Math.min(0.25, (now - last) / 1000);
        last = now;
        const cars = debug.snapshot().traffic as unknown as Civilian[];
        const length = (c: Civilian): number => lengths[c.design] ?? 0;
        const width = (c: Civilian): number => widths[c.design] ?? 0;

        cars.forEach((car, i) => {
          designs.add(car.design);
          const was = previous[i];
          if (!was || was.design !== car.design || was.crashed || car.crashed) return;
          const dx = car.x - was.x;
          const dz = car.z - was.z;
          const moved = Math.hypot(dx, dz);
          // Standing still, or put somewhere else (cars left behind come back near the player).
          if (moved < 0.1 || moved > 8) return;
          const alongZ = Math.abs(offX(car.x)) < 5 && Math.abs(offZ(car.z)) > JUNCTION && Math.abs(dz) > 4 * Math.abs(dx);
          const alongX = Math.abs(offZ(car.z)) < 5 && Math.abs(offX(car.x)) > JUNCTION && Math.abs(dx) > 4 * Math.abs(dz);
          if (alongZ === alongX) return;
          log.driving += 1;
          drivers.add(i);
          // Left-hand traffic: going -Z the left is -X, going +X the left is -Z.
          const left = alongZ ? offX(car.x) * Math.sign(dz) : -offZ(car.z) * Math.sign(dx);
          if (left > 0.2) log.onTheLeft += 1;
          const way = alongZ ? (dz < 0 ? 0 : 1) : dx < 0 ? 2 : 3;
          log.ways[way] += 1;
        });

        for (let i = 0; i < cars.length; i += 1) {
          const a = cars[i];
          if (!a || a.crashed) continue;
          for (let j = i + 1; j < cars.length; j += 1) {
            const b = cars[j];
            if (!b || b.crashed) continue;
            const x = Math.abs(a.x - b.x);
            const z = Math.abs(a.z - b.z);
            if (x > 10 && z > 10) continue;
            log.pairs += 1;
            // Whichever way they point, cars this close are inside each other.
            let inside = Math.hypot(x, z) < 0.45 * (width(a) + width(b));
            // On the same street away from junctions both point along it, so the lengths count.
            const gap = 0.45 * (length(a) + length(b));
            const side = 0.4 * (width(a) + width(b));
            const onZ = (c: Civilian): boolean => Math.abs(offX(c.x)) < 5 && Math.abs(offZ(c.z)) > JUNCTION;
            const onX = (c: Civilian): boolean => Math.abs(offZ(c.z)) < 5 && Math.abs(offX(c.x)) > JUNCTION;
            if (onZ(a) && onZ(b) && x < side && z < gap) inside = true;
            if (onX(a) && onX(b) && z < side && x < gap) inside = true;
            if (inside && log.overlaps.length < 5) {
              const at = (c: Civilian): string => `design ${c.design} at ${c.x.toFixed(1)}, ${c.z.toFixed(1)}`;
              log.overlaps.push(`${at(a)} and ${at(b)}`);
            }
          }
        }

        previous = cars;
        log.designs = [...designs];
        log.drivers = [...drivers];
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    },
    { lengths: TRAFFIC_DESIGNS.map((d) => d.length), widths: TRAFFIC_DESIGNS.map((d) => d.width), block: BLOCK },
  );
}

/** Let the game run for this many seconds of its own time. */
async function letItRun(page: Page, seconds: number): Promise<void> {
  const since = (await trafficLog(page)).gameSeconds;
  await expect
    .poll(async () => (await trafficLog(page)).gameSeconds - since, { timeout: SLOW, intervals: [500, 1000] })
    .toBeGreaterThan(seconds);
}

/** On the parking shoulder of the starting street, out of everyone's way. */
const SHOULDER_X = -4.3;

test.describe("civilian traffic", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("escape.police", "off"));
  });

  test("the streets around the player are full of moving cars that keep left and apart", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await placeCar(page, SHOULDER_X, 0);
    await expect.poll(async () => (await snapshot(page)).traffic.length, { timeout: 60_000 }).toBeGreaterThanOrEqual(40);
    const start = await snapshot(page);
    expect(start.traffic.filter((c) => away(start, c) < 400).length).toBeGreaterThanOrEqual(40);
    expect(start.trafficHits).toBe(0);
    await shot(page, testInfo, "traffic");

    await letItRun(page, 20);
    const log = await trafficLog(page);
    // Plenty of different cars really drove, in all four directions.
    expect(log.drivers.length).toBeGreaterThanOrEqual(20);
    expect(log.driving).toBeGreaterThan(200);
    expect(Math.min(...log.ways)).toBeGreaterThan(0);
    // On the left. A few may be swinging out round something in the way.
    expect(log.onTheLeft / log.driving).toBeGreaterThan(0.95);
    // Queueing, not driving through each other.
    expect(log.pairs).toBeGreaterThan(0);
    expect(log.overlaps).toEqual([]);

    const s = await snapshot(page);
    expect(s.traffic.every((c) => insideCity(c.x, c.z))).toBe(true);
    await shot(page, testInfo, "traffic-later");
    expect(problems).toEqual([]);
  });

  test("all ten designs drive around", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    expect(TRAFFIC_DESIGNS).toHaveLength(10);
    const all = TRAFFIC_DESIGNS.map((_, i) => i);
    // The rare ones (a bus is 1 car in 30) may not be here at once: look around in other districts.
    const spots = [0, 5, -5, 3, -3, 1, -1];
    let stop = 0;
    await expect
      .poll(async () => {
        const k = (spots[stop % spots.length] ?? 0) * BLOCK;
        stop += 1;
        await placeCar(page, k + SHOULDER_X, 0);
        await letItRun(page, 1);
        return (await trafficLog(page)).designs.sort((a, b) => a - b);
      }, { timeout: 300_000, intervals: [100] })
      .toEqual(all);
    await shot(page, testInfo, "all-designs-seen");
    expect(problems).toEqual([]);
  });

  test("hitting a car costs health and crashes it", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await letItRun(page, 1);
    const before = await snapshot(page);
    expect(before.trafficHits).toBe(0);
    expect(before.health).toBe(100);

    // Record the frame of the first hit, so later knocks cannot stand in for it.
    await page.evaluate(() => {
      const holder = window as unknown as { __FIRST_HIT__: Snapshot | null };
      holder.__FIRST_HIT__ = null;
      const look = (): void => {
        const s = window.__ESCAPE_DEBUG__?.snapshot() as unknown as Snapshot | undefined;
        if (s && s.trafficHits > 0) holder.__FIRST_HIT__ = s;
        else requestAnimationFrame(look);
      };
      look();
    });

    // Drive up the wrong side of the starting street, head-on into whoever comes.
    await placeCar(page, 1.75, 0);
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).trafficHits, { timeout: SLOW }).toBeGreaterThan(0);
    await page.keyboard.up("KeyW");

    const hit = await page.evaluate(() => (window as unknown as { __FIRST_HIT__: Snapshot }).__FIRST_HIT__);
    // The car had touched no wall, tree or lamp, so the health was lost to the other car.
    expect(hit.hits).toBe(before.hits);
    expect(hit.health).toBeLessThan(100);
    await shot(page, testInfo, "traffic-hit");

    // A hard hit wrecks the other car. Shrugged off (a heavy bus, a light touch)? Another run at the next one.
    await expect
      .poll(async () => {
        const s = await snapshot(page);
        const crashed = s.traffic.filter((c) => c.crashed && away(s, c) < 60).length;
        if (crashed === 0 && Math.abs(s.speed) < 1) {
          await page.keyboard.up("KeyW");
          await page.evaluate(() => window.__ESCAPE_DEBUG__?.setHealth(100));
          await placeCar(page, 1.75, s.z < -300 ? 200 : s.z - 40);
          await page.keyboard.down("KeyW");
          await letItRun(page, 3);
        }
        return crashed;
      }, { timeout: SLOW })
      .toBeGreaterThan(0);
    await page.keyboard.up("KeyW");
    await shot(page, testInfo, "traffic-crash");

    // R clears the road and repairs the car.
    await page.keyboard.press("KeyR", { delay: 150 });
    await expect.poll(async () => (await snapshot(page)).health, { timeout: 30_000 }).toBe(100);
    expect(problems).toEqual([]);
  });

  test("the traffic follows the player after a jump far away, also into a corner of the city", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await expect.poll(async () => (await snapshot(page)).traffic.length, { timeout: 60_000 }).toBeGreaterThanOrEqual(40);

    /** Cars within 300 m of the player. */
    const around = async (): Promise<number> => {
      const s = await snapshot(page);
      return s.traffic.filter((c) => away(s, c) < 300).length;
    };
    // Near the east border, but at most 5 km away, where few of the cars from the start are.
    const blocks = Math.min(50, Math.round(RING_X / BLOCK) - 2);
    const x = blocks * BLOCK + SHOULDER_X;
    const start = await snapshot(page);
    expect(start.traffic.filter((c) => Math.hypot(c.x - x, c.z) < 300).length).toBeLessThan(40);
    await placeCar(page, x, 0);
    await expect.poll(around, { timeout: SLOW }).toBeGreaterThanOrEqual(40);
    await shot(page, testInfo, "traffic-after-jump");

    // In a corner only a quarter of the surroundings is city, so there may be fewer; all inside the wall.
    await placeCar(page, RING_X + SHOULDER_X, RING_Z - 50);
    await expect.poll(around, { timeout: SLOW }).toBeGreaterThanOrEqual(10);
    await letItRun(page, 5);
    const s = await snapshot(page);
    expect(s.traffic.filter((c) => !insideCity(c.x, c.z))).toEqual([]);
    await shot(page, testInfo, "traffic-at-the-corner");
    expect(problems).toEqual([]);
  });
});

test.describe("traffic and police together", () => {
  test("ten police cars chase through the traffic without errors", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await page.evaluate(() => window.__ESCAPE_DEBUG__?.setLevel(9));
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).police.length, { timeout: SLOW }).toBe(10);
    await page.keyboard.up("KeyW");
    const start = await snapshot(page);
    expect(start.policeCount).toBe(10);
    expect(start.traffic.length).toBeGreaterThanOrEqual(40);
    await expect(page.locator("#chase-level")).toHaveText("LEVEL 9 · 10 POLICE");
    await shot(page, testInfo, "police-and-traffic");

    // Let them all drive (and crash) for a while; everything must stay a real number inside the city.
    await letItRun(page, 15);
    const s = await snapshot(page);
    expect(s.police).toHaveLength(10);
    const everyone = [...s.police, ...s.traffic, { x: s.x, z: s.z }];
    expect(everyone.filter((c) => !Number.isFinite(c.x) || !Number.isFinite(c.z) || !insideCity(c.x, c.z))).toEqual([]);
    await shot(page, testInfo, "police-and-traffic-later");
    expect(problems).toEqual([]);
  });
});
