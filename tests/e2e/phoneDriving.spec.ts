import { type Browser, devices, expect, type Page, test } from "@playwright/test";
import { GameConfig } from "../../src/core/GameConfig";

/**
 * Driving the car from the phone, end to end: game page (TV) plus an emulated phone held
 * sideways (Pixel 5 landscape), through the real phone-link server.
 * Touches are sent as pointer events with their own pointer ids, so two fingers can be held
 * at once (steering with one thumb while pressing GAS with the other).
 */

interface Snapshot {
  x: number;
  z: number;
  heading: number;
  speed: number;
  started: boolean;
  phoneFresh: boolean;
  driveSteer: number;
  driveThrottle: number;
  gear: string;
  ignition: string;
}

/** Dashboard gear as a number: R is -1, N is 0, then 1 to 5. */
function gearRank(gear: string): number {
  if (gear === "R") return -1;
  if (gear === "N") return 0;
  return Number(gear);
}

async function gearOf(page: Page): Promise<number> {
  return gearRank((await snapshot(page)).gear);
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot();
  });
}

function watchErrors(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  return problems;
}

/**
 * Open the game, pair a phone from the QR link, and start the game with the phone.
 * `path` may carry `?phoneGraceMs=` (dev only) to shorten how long a dropped phone's place is kept.
 */
async function startWithPhone(page: Page, browser: Browser, path = "/"): Promise<Page> {
  await page.goto(path);
  await expect(page.locator("#pairing-qr svg")).toHaveCount(1);
  const url = (await page.locator("#pairing-qr").getAttribute("data-url")) ?? "";
  const context = await browser.newContext({ ...devices["Pixel 5 landscape"] });
  const phone = await context.newPage();
  await phone.goto(url);
  await expect(phone.locator("#controls")).toBeVisible();
  await expect(page.locator("#start-phone")).toBeEnabled();
  await page.click("#start-phone");
  await expect.poll(async () => (await snapshot(page)).started).toBe(true);
  return phone;
}

async function centre(phone: Page, selector: string): Promise<{ x: number; y: number }> {
  const box = await phone.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} is not visible`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Put a finger down on a control. */
async function touchDown(phone: Page, selector: string, pointerId: number, dx = 0): Promise<{ x: number; y: number }> {
  const c = await centre(phone, selector);
  await phone.locator(selector).dispatchEvent("pointerdown", {
    pointerId,
    pointerType: "touch",
    isPrimary: pointerId === 1,
    clientX: c.x + dx,
    clientY: c.y,
    bubbles: true,
  });
  return c;
}

async function touchMove(phone: Page, selector: string, pointerId: number, clientX: number, clientY: number): Promise<void> {
  await phone.locator(selector).dispatchEvent("pointermove", { pointerId, pointerType: "touch", clientX, clientY, bubbles: true });
}

async function touchUp(phone: Page, selector: string, pointerId: number): Promise<void> {
  await phone.locator(selector).dispatchEvent("pointerup", { pointerId, pointerType: "touch", bubbles: true });
}

test.describe("driving with the phone", () => {
  test("holding GAS on the phone drives the car forward, and letting go releases it", async ({ page, browser }) => {
    const tvProblems = watchErrors(page);
    const phone = await startWithPhone(page, browser);
    const phoneProblems = watchErrors(phone);

    await touchDown(phone, "#pedal-gas", 2);
    await expect(phone.locator("#pedal-gas")).toHaveClass(/is-pressed/);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(1);
    // Software rendering draws the city at a few FPS, so wait for speed, not time.
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(5);
    const moving = await snapshot(page);
    expect(moving.z).toBeLessThan(-1);
    expect(moving.phoneFresh).toBe(true);
    // "Phone · WebRTC · 12 ms" or "Phone · WebSocket · …", depending on the path in use.
    await expect(page.locator("#input-chip")).toHaveText(/^Phone/);

    await touchUp(phone, "#pedal-gas", 2);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(0);
    expect(tvProblems).toEqual([]);
    expect(phoneProblems).toEqual([]);
    await phone.context().close();
  });

  test("dragging the wheel right while holding GAS turns the car right (two fingers at once)", async ({ page, browser }, testInfo) => {
    const phone = await startWithPhone(page, browser);
    await touchDown(phone, "#pedal-gas", 2);
    // GAS cranks the engine first (about 0.9 s): wait until the car is moving before steering.
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(3);

    const start = await touchDown(phone, "#steer-pad", 1);
    const width = (await phone.locator("#steer-pad").boundingBox())!.width;
    await touchMove(phone, "#steer-pad", 1, start.x + width * 0.2, start.y);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBeGreaterThan(0.4);
    // The drawn wheel on the phone turns too.
    expect(await phone.locator("#steer-wheel").evaluate((el) => (el as SVGElement).style.transform)).toMatch(/rotate\(\d/);

    const phonePath = testInfo.outputPath("phone-controls-driving.png");
    await phone.screenshot({ path: phonePath });
    await testInfo.attach("phone-controls-driving", { path: phonePath, contentType: "image/png" });

    // Software rendering runs at a few FPS: wait for the turn, not a fixed time.
    await expect.poll(async () => (await snapshot(page)).heading, { timeout: 30_000 }).toBeGreaterThan(0.05);
    const turned = await snapshot(page);
    expect(turned.heading).toBeGreaterThan(0.05);
    expect(turned.x).toBeGreaterThan(GameConfig.world.spawnX);

    const tvPath = testInfo.outputPath("tv-driving-with-phone.png");
    await page.screenshot({ path: tvPath });
    await testInfo.attach("tv-driving-with-phone", { path: tvPath, contentType: "image/png" });

    // Letting go of the wheel straightens the steering.
    await touchUp(phone, "#steer-pad", 1);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBe(0);
    await touchUp(phone, "#pedal-gas", 2);
    await phone.context().close();
  });

  test("BRAKE on the phone stops the car", async ({ page, browser }) => {
    const phone = await startWithPhone(page, browser);
    await touchDown(phone, "#pedal-gas", 2);
    // Software rendering in the tests draws the city at a few FPS, so wait for speed, not time.
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(3);
    await touchUp(phone, "#pedal-gas", 2);

    await touchDown(phone, "#pedal-brake", 3);
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 8000 }).toBeLessThanOrEqual(0);
    await touchUp(phone, "#pedal-brake", 3);
    await phone.context().close();
  });

  test("if the phone goes quiet, the car goes neutral within 1.5 s", async ({ page, browser }) => {
    const phone = await startWithPhone(page, browser);
    await touchDown(phone, "#pedal-gas", 2);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(1);

    // Stop the phone sending anything while its connections stay open (like a frozen app):
    // both the WebSocket and the direct WebRTC data channel.
    const quietAt = Date.now();
    await phone.evaluate(() => {
      WebSocket.prototype.send = () => undefined;
      RTCDataChannel.prototype.send = () => undefined;
    });
    await expect.poll(async () => (await snapshot(page)).driveThrottle, { timeout: 4000, intervals: [100] }).toBe(0);
    const tookMs = Date.now() - quietAt;
    expect(tookMs).toBeLessThan(3000); // 1.5 s timeout plus test overhead
    expect((await snapshot(page)).phoneFresh).toBe(false);
    await phone.context().close();
  });

  test("if the phone disconnects mid-game and does not come back, the game pauses and shows the linking screen", async ({ page, browser }) => {
    // Grace period shortened to 1.5 s (dev only); the real one is 30 s.
    const phone = await startWithPhone(page, browser, "/?phoneGraceMs=1500");
    await touchDown(phone, "#pedal-gas", 2);
    await page.waitForTimeout(1000);
    await phone.context().close();

    // First the game waits for the phone, still running, with a small notice...
    await expect(page.locator("#phone-notice")).toBeVisible();
    // ...then, when the grace period is over, it pauses and shows the linking screen.
    await expect(page.locator("#pairing")).not.toHaveClass(/pairing--hidden/);
    await expect(page.locator("#phone-notice")).toBeHidden();
    await expect(page.locator("#pairing-notice")).toContainText("Phone disconnected");
    await expect.poll(async () => (await snapshot(page)).started).toBe(false);
    // Paused: the car does not move.
    const a = await snapshot(page);
    await page.waitForTimeout(500);
    const b = await snapshot(page);
    expect(b.z).toBe(a.z);
    // A new code is ready for the phone to pair again.
    await expect(page.locator("#pairing")).toHaveAttribute("data-state", "waiting");
  });

  test("TILT steers by turning the phone, CENTRE re-centres, and WHEEL still works", async ({ page, browser }, testInfo) => {
    const phone = await startWithPhone(page, browser);
    const phoneProblems = watchErrors(phone);
    // No real sensor in the test browser, so the phone starts on WHEEL.
    await expect(phone.locator("#mode-wheel")).toHaveAttribute("aria-pressed", "true");

    await phone.click("#mode-tilt");
    await expect(phone.locator("#mode-tilt")).toHaveAttribute("aria-pressed", "true");
    await expect(phone.locator("#tilt-centre")).toBeVisible();

    /**
     * Send orientation readings for the phone held sideways, screen tipped back 30°, and turned
     * `wheelDeg` clockwise (right) as the player sees it. Built from the physical pose, not from
     * the game's own maths: in landscape-primary (screen angle 90) the phone's top points left
     * and turning clockwise lifts it; in landscape-secondary (270) the top points right and
     * turning clockwise lowers it. "Up" in the phone's axes is turned into W3C beta and gamma.
     */
    const tiltPhone = (wheelDeg: number): Promise<void> =>
      phone.evaluate(async (wheel) => {
        const rad = Math.PI / 180;
        const side = screen.orientation.angle === 270 ? -1 : 1;
        const tip = 30 * rad;
        const w = wheel * rad;
        const up = { x: side * Math.cos(w) * Math.cos(tip), y: side * Math.sin(w) * Math.cos(tip), z: Math.sin(tip) };
        const beta = Math.asin(up.y) / rad;
        const gamma = Math.atan2(-up.x, up.z) / rad;
        for (let i = 0; i < 12; i += 1) {
          window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta, gamma, absolute: false }));
          await new Promise((r) => setTimeout(r, 20));
        }
      }, wheelDeg);

    // Landscape-primary first (the emulated Pixel 5 landscape).
    expect(await phone.evaluate(() => screen.orientation.angle)).toBe(90);
    await tiltPhone(0); // calibrates straight ahead
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBe(0);
    await tiltPhone(25);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBeGreaterThan(0.4);
    expect(await phone.locator("#steer-wheel").evaluate((el) => (el as SVGElement).style.transform)).toMatch(/rotate\(\d/);
    // The steer bar fills from the centre to the right.
    await expect(phone.locator("#tilt-meter")).toBeVisible();
    await expect.poll(() => phone.locator("#tilt-meter-fill").evaluate((el) => parseFloat((el as HTMLElement).style.width))).toBeGreaterThan(15);
    expect(await phone.locator("#tilt-meter-fill").evaluate((el) => (el as HTMLElement).style.left)).toBe("50%");
    const phonePath = testInfo.outputPath("phone-controls-tilt.png");
    await phone.screenshot({ path: phonePath });
    await testInfo.attach("phone-controls-tilt", { path: phonePath, contentType: "image/png" });

    await tiltPhone(-25);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBeLessThan(-0.4);
    // CENTRE takes the current pose as straight ahead.
    await phone.click("#tilt-centre");
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBe(0);
    await tiltPhone(-25);
    expect((await snapshot(page)).driveSteer).toBe(0);
    expect(await phone.evaluate(() => localStorage.getItem("escape.steerMode"))).toBe("tilt");

    // The other landscape (phone turned round, top to the right): turning clockwise must still
    // steer right.
    const cdp = await phone.context().newCDPSession(phone);
    const size = phone.viewportSize()!;
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: size.width,
      height: size.height,
      deviceScaleFactor: devices["Pixel 5 landscape"].deviceScaleFactor,
      mobile: true,
      screenOrientation: { type: "landscapeSecondary", angle: 270 },
    });
    await expect.poll(() => phone.evaluate(() => screen.orientation.angle)).toBe(270);
    await tiltPhone(0);
    await phone.click("#tilt-centre");
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBe(0);
    await tiltPhone(25);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBeGreaterThan(0.4);
    await tiltPhone(-25);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBeLessThan(-0.4);
    await tiltPhone(0);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBe(0);

    // Back to WHEEL: dragging steers again and tilting no longer does.
    await phone.click("#mode-wheel");
    await expect(phone.locator("#tilt-centre")).toBeHidden();
    await expect(phone.locator("#tilt-meter")).toBeHidden();
    expect(await phone.evaluate(() => localStorage.getItem("escape.steerMode"))).toBe("wheel");
    await tiltPhone(10);
    expect((await snapshot(page)).driveSteer).toBe(0);
    const start = await touchDown(phone, "#steer-pad", 1);
    const width = (await phone.locator("#steer-pad").boundingBox())!.width;
    await touchMove(phone, "#steer-pad", 1, start.x + width * 0.2, start.y);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBeGreaterThan(0.4);
    await touchUp(phone, "#steer-pad", 1);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBe(0);
    expect(phoneProblems).toEqual([]);
    await phone.context().close();
  });

  test("TILT gives a thumb layout: BRAKE with DOWN above it on the left, GAS with UP above it on the right, and they shift gears", async ({
    page,
    browser,
  }, testInfo) => {
    const tvProblems = watchErrors(page);
    const phone = await startWithPhone(page, browser);
    const phoneProblems = watchErrors(phone);
    // WHEEL (the start in the test browser): no shift buttons, the wheel area is shown.
    await expect(phone.locator("#steer-pad")).toBeVisible();
    await expect(phone.locator("#btn-shift-up")).toBeHidden();
    await expect(phone.locator("#btn-shift-down")).toBeHidden();

    await phone.click("#mode-tilt");
    // A few level readings, so the phone does not fall back to WHEEL for lack of sensor readings.
    await phone.evaluate(async () => {
      for (let i = 0; i < 5; i += 1) {
        window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta: 0, gamma: -60, absolute: false }));
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    await expect(phone.locator("#mode-tilt")).toHaveAttribute("aria-pressed", "true");
    await expect(phone.locator("#steer-pad")).toBeHidden();
    for (const id of [
      "#btn-shift-up",
      "#btn-shift-down",
      "#pedal-gas",
      "#pedal-brake",
      "#btn-handbrake",
      "#btn-horn",
      "#btn-lights",
      "#btn-engine",
      "#btn-signal-left",
      "#btn-signal-right",
      "#tilt-centre",
      "#tilt-meter",
    ]) {
      await expect(phone.locator(id), id).toBeVisible();
    }

    // Layout, from the boxes on the screen (Pixel 5 held sideways).
    const box = async (selector: string): Promise<{ x: number; y: number; width: number; height: number }> => {
      const b = await phone.locator(selector).boundingBox();
      if (!b) throw new Error(`${selector} has no box`);
      return b;
    };
    const viewport = phone.viewportSize()!;
    const brake = await box("#pedal-brake");
    const gas = await box("#pedal-gas");
    const down = await box("#btn-shift-down");
    const up = await box("#btn-shift-up");
    const handbrake = await box("#btn-handbrake");
    // BRAKE and DOWN on the left, GAS and UP on the right.
    expect(brake.x + brake.width).toBeLessThan(viewport.width / 2);
    expect(down.x + down.width).toBeLessThan(viewport.width / 2);
    expect(gas.x).toBeGreaterThan(viewport.width / 2);
    expect(up.x).toBeGreaterThan(viewport.width / 2);
    // DOWN directly above BRAKE, UP directly above GAS (same column, not overlapping).
    expect(down.y + down.height).toBeLessThanOrEqual(brake.y + 1);
    expect(up.y + up.height).toBeLessThanOrEqual(gas.y + 1);
    expect(Math.abs(down.x + down.width / 2 - (brake.x + brake.width / 2))).toBeLessThan(10);
    expect(Math.abs(up.x + up.width / 2 - (gas.x + gas.width / 2))).toBeLessThan(10);
    // Thumb-sized, and clear of the screen edges.
    for (const b of [brake, gas, down, up]) {
      expect(b.width).toBeGreaterThanOrEqual(120);
      expect(b.height).toBeGreaterThanOrEqual(64);
      expect(b.x).toBeGreaterThanOrEqual(8);
      expect(b.x + b.width).toBeLessThanOrEqual(viewport.width - 8);
      expect(b.y + b.height).toBeLessThanOrEqual(viewport.height - 4);
    }
    // The pedals are the bigger targets.
    expect(brake.height).toBeGreaterThan(down.height);
    expect(gas.height).toBeGreaterThan(up.height);
    // HANDBRAKE between the pedals, at the bottom.
    expect(handbrake.x).toBeGreaterThanOrEqual(brake.x + brake.width);
    expect(handbrake.x + handbrake.width).toBeLessThanOrEqual(gas.x);
    expect(Math.abs(handbrake.y + handbrake.height - (brake.y + brake.height))).toBeLessThan(10);
    const phonePath = testInfo.outputPath("phone-controls-tilt-thumbs.png");
    await phone.screenshot({ path: phonePath });
    await testInfo.attach("phone-controls-tilt-thumbs", { path: phonePath, contentType: "image/png" });

    // Start the engine if it is off (tap ENGINE; it cranks for about a second).
    if ((await snapshot(page)).ignition === "off") {
      await touchDown(phone, "#btn-engine", 5);
      await touchUp(phone, "#btn-engine", 5);
    }
    await expect.poll(async () => (await snapshot(page)).ignition, { timeout: 20_000 }).toBe("running");

    // UP shifts up one gear, DOWN shifts back down one.
    const before = await gearOf(page);
    await touchDown(phone, "#btn-shift-up", 3);
    await expect(phone.locator("#btn-shift-up")).toHaveClass(/is-pressed/);
    await expect.poll(() => gearOf(page)).toBe(before + 1);
    await touchUp(phone, "#btn-shift-up", 3);
    await expect(phone.locator("#btn-shift-up")).not.toHaveClass(/is-pressed/);
    await touchDown(phone, "#btn-shift-down", 4);
    await expect(phone.locator("#btn-shift-down")).toHaveClass(/is-pressed/);
    await expect.poll(() => gearOf(page)).toBe(before);
    // Holding a shift button shifts only once.
    await page.waitForTimeout(500);
    expect(await gearOf(page)).toBe(before);
    await touchUp(phone, "#btn-shift-down", 4);

    // Into first gear, then hold GAS: the car speeds up.
    for (let i = 0; i < 3 && (await gearOf(page)) < 1; i += 1) {
      const g = await gearOf(page);
      await touchDown(phone, "#btn-shift-up", 3);
      await expect.poll(() => gearOf(page)).toBe(g + 1);
      await touchUp(phone, "#btn-shift-up", 3);
    }
    expect(await gearOf(page)).toBe(1);
    await touchDown(phone, "#pedal-gas", 2);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(1);
    // Software rendering draws the city at a few FPS, so wait for speed, not time.
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(3);

    // Right thumb: GAS and UP at once (two fingers). The throttle stays on and the gear goes up.
    await touchDown(phone, "#btn-shift-up", 3);
    await expect(phone.locator("#pedal-gas")).toHaveClass(/is-pressed/);
    await expect(phone.locator("#btn-shift-up")).toHaveClass(/is-pressed/);
    await expect.poll(() => gearOf(page)).toBe(2);
    expect((await snapshot(page)).driveThrottle).toBe(1);
    await touchUp(phone, "#btn-shift-up", 3);
    await touchUp(phone, "#pedal-gas", 2);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(0);

    // Left thumb: BRAKE and DOWN at once.
    await touchDown(phone, "#pedal-brake", 6);
    await touchDown(phone, "#btn-shift-down", 4);
    await expect(phone.locator("#pedal-brake")).toHaveClass(/is-pressed/);
    await expect(phone.locator("#btn-shift-down")).toHaveClass(/is-pressed/);
    await expect.poll(() => gearOf(page)).toBe(1);
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 15_000 }).toBeLessThanOrEqual(0.5);
    await touchUp(phone, "#btn-shift-down", 4);
    await touchUp(phone, "#pedal-brake", 6);

    // Back to WHEEL: the wheel area returns and the shift buttons go away.
    await phone.click("#mode-wheel");
    await expect(phone.locator("#steer-pad")).toBeVisible();
    await expect(phone.locator("#btn-shift-up")).toBeHidden();
    await expect(phone.locator("#btn-shift-down")).toBeHidden();
    expect(tvProblems).toEqual([]);
    expect(phoneProblems).toEqual([]);
    await phone.context().close();
  });

  test("switching away from the controller app releases every control", async ({ page, browser }) => {
    const phone = await startWithPhone(page, browser);
    await touchDown(phone, "#pedal-gas", 2);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(1);
    await phone.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(0);
    await expect(phone.locator("#pedal-gas")).not.toHaveClass(/is-pressed/);
    await phone.context().close();
  });
});
