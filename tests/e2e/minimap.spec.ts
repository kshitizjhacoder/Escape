import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { BLOCK } from "../../src/world/CityLayout";
import { RING_X } from "../../src/world/CityLimits";

/**
 * The minimap of the third-person view: the map, the gear and the speed, and the police on it.
 * The cockpit view hides it, because the dashboard there has its own map.
 */

// Software rendering runs at a few FPS, so every wait is for a state, with a generous limit.
test.describe.configure({ timeout: 300_000 });

interface Snapshot {
  x: number;
  z: number;
  view: "chase" | "cockpit";
  gear: string;
  gearbox: "auto" | "manual";
  kmh: number;
  speed: number;
  minimapPolice: number;
  police: { x: number; z: number }[];
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot() as unknown as Snapshot;
  });
}

/** The gear and speed on the minimap with the game state of the same moment (read between two frames). */
async function readout(page: Page): Promise<{ gearText: string; speedText: string; state: Snapshot }> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    const text = (id: string): string => (document.getElementById(id)?.textContent ?? "").trim();
    return {
      gearText: text("minimap-gear"),
      speedText: text("minimap-speed"),
      state: debug.snapshot() as unknown as Snapshot,
    };
  });
}

const distances = (s: Snapshot): number[] => s.police.map((p) => Math.hypot(p.x - s.x, p.z - s.z));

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

/** How many different colours the map canvas holds: 1 when it is blank. */
async function mapColours(page: Page): Promise<number> {
  return page.locator("#minimap canvas").first().evaluate((node) => {
    const source = node as HTMLCanvasElement;
    if (source.width === 0 || source.height === 0) return 0;
    const copy = document.createElement("canvas");
    copy.width = source.width;
    copy.height = source.height;
    const ctx = copy.getContext("2d");
    if (!ctx) return 0;
    ctx.drawImage(source, 0, 0);
    const pixels = new Uint32Array(ctx.getImageData(0, 0, copy.width, copy.height).data.buffer);
    return new Set(pixels).size;
  });
}

/** The minimap shows this gear ("2", or with the gearbox mode "M2"), and it is the gear in use. */
async function expectGear(page: Page, gear: string): Promise<void> {
  await expect
    .poll(async () => {
      const r = await readout(page);
      return `${r.state.gear} shown as ${r.gearText.replace(/^[AM](?=\d$)/, "")}`;
    }, { timeout: 30_000 })
    .toBe(`${gear} shown as ${gear}`);
}

// Police and traffic stay off here (the config's default), so nothing hits the car.
test.describe("minimap", () => {
  test("shows in third person, hides in the cockpit view, and comes back", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    const map = page.locator("#minimap");
    await expect(map).toBeVisible({ timeout: 30_000 });
    await expect(map).toBeInViewport({ ratio: 1 });
    expect((await snapshot(page)).view).toBe("chase");
    await expect.poll(() => mapColours(page), { timeout: 30_000 }).toBeGreaterThan(3);
    expect((await snapshot(page)).minimapPolice).toBe(0);
    await shot(page, testInfo, "minimap-third-person");

    await page.keyboard.press("KeyV", { delay: 150 });
    await expect.poll(async () => (await snapshot(page)).view, { timeout: 30_000 }).toBe("cockpit");
    await expect(map).toBeHidden();
    await shot(page, testInfo, "cockpit-without-minimap");

    await page.keyboard.press("KeyV", { delay: 150 });
    await expect.poll(async () => (await snapshot(page)).view, { timeout: 30_000 }).toBe("chase");
    await expect(map).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("shows the speed, and the gear as X and Z change it", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await expectGear(page, "N");
    await expect(page.locator("#minimap-speed")).toHaveText("0 km/h");

    // The first X switches to manual, in 1st.
    await page.keyboard.press("KeyX", { delay: 150 });
    await expectGear(page, "1");
    expect((await snapshot(page)).gearbox).toBe("manual");

    await page.keyboard.down("KeyW");
    // 1st runs out at 47 km/h, so wait for a speed it reaches easily.
    await expect
      .poll(async () => {
        const { speedText, state } = await readout(page);
        const shown = Number(/^(\d+) km\/h$/.exec(speedText)?.[1] ?? NaN);
        return shown > 20 && Math.abs(shown - state.kmh) <= 2;
      }, { timeout: 60_000 })
      .toBe(true);

    await page.keyboard.press("KeyX", { delay: 150 });
    await expectGear(page, "2");
    await shot(page, testInfo, "minimap-second-gear");
    await page.keyboard.up("KeyW");

    // Let it slow down first: a downshift that would over-rev the engine (above 13.8 m/s) is refused.
    await page.keyboard.down("KeyS");
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 60_000 }).toBeLessThan(9);
    await page.keyboard.up("KeyS");
    await page.keyboard.press("KeyZ", { delay: 150 });
    await expectGear(page, "1");
    await page.keyboard.press("KeyZ", { delay: 150 });
    await expectGear(page, "N");
    expect(problems).toEqual([]);
  });
});

test.describe("police on the minimap", () => {
  // The config switches police and civilian traffic off; here the police are on.
  test.use({ storageState: { cookies: [], origins: [] } });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("escape.traffic", "off"));
  });

  test("marks all ten police cars of level 9", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await page.evaluate(() => window.__ESCAPE_DEBUG__?.setLevel(9));
    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).police.length, { timeout: 120_000 }).toBe(10);
    await page.keyboard.up("KeyW");
    await expect.poll(async () => (await snapshot(page)).minimapPolice, { timeout: 30_000 }).toBe(10);
    await shot(page, testInfo, "minimap-ten-police");
    expect(problems).toEqual([]);
  });

  test("marks every police car, near and far off, and none once the chase is over", async ({ page }, testInfo) => {
    const problems = await openGame(page);
    await expect(page.locator("#minimap")).toBeVisible({ timeout: 30_000 });
    expect((await snapshot(page)).minimapPolice).toBe(0);

    await page.keyboard.down("KeyW");
    await expect.poll(async () => (await snapshot(page)).police.length, { timeout: 120_000 }).toBe(2);
    await page.keyboard.up("KeyW");
    await expect.poll(async () => (await snapshot(page)).minimapPolice, { timeout: 30_000 }).toBe(2);
    await shot(page, testInfo, "minimap-police");

    // On a street at least 500 m away (inside the border) both cars are far off the map (260 m across), and still
    // marked (on its edge). Timing sensitive: they come after the player at up to 33 m/s, so they
    // are more than 200 m away for some 8 s of game time at least.
    await page.evaluate((x) => window.__ESCAPE_DEBUG__?.placeCar(x, 0, 0), Math.min(1500, RING_X - BLOCK) - 1.75);
    await expect
      .poll(async () => {
        const s = await snapshot(page);
        const far = distances(s).filter((d) => d > 200).length;
        return `${far} far off, ${s.minimapPolice} marked`;
      }, { timeout: 30_000, intervals: [100, 250] })
      .toBe("2 far off, 2 marked");
    await shot(page, testInfo, "minimap-police-far-off");

    await page.keyboard.press("KeyR", { delay: 150 });
    await expect
      .poll(async () => {
        const s = await snapshot(page);
        return `${s.police.length} cars, ${s.minimapPolice} marked`;
      }, { timeout: 30_000 })
      .toBe("0 cars, 0 marked");
    expect(problems).toEqual([]);
  });
});
