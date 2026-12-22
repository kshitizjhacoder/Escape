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

/** Open the game, pair a phone from the QR link, and start the game with the phone. */
async function startWithPhone(page: Page, browser: Browser): Promise<Page> {
  await page.goto("/");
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
    await page.waitForTimeout(800);

    const start = await touchDown(phone, "#steer-pad", 1);
    const width = (await phone.locator("#steer-pad").boundingBox())!.width;
    await touchMove(phone, "#steer-pad", 1, start.x + width * 0.2, start.y);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBeGreaterThan(0.4);
    // The drawn wheel on the phone turns too.
    expect(await phone.locator("#steer-wheel").evaluate((el) => (el as SVGElement).style.transform)).toMatch(/rotate\(\d/);

    const phonePath = testInfo.outputPath("phone-controls-driving.png");
    await phone.screenshot({ path: phonePath });
    await testInfo.attach("phone-controls-driving", { path: phonePath, contentType: "image/png" });

    await page.waitForTimeout(700);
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

  test("if the phone disconnects mid-game, the game pauses and shows the linking screen", async ({ page, browser }) => {
    const phone = await startWithPhone(page, browser);
    await touchDown(phone, "#pedal-gas", 2);
    await page.waitForTimeout(1000);
    await phone.context().close();

    await expect(page.locator("#pairing")).not.toHaveClass(/pairing--hidden/);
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
     * Send orientation readings for the phone held sideways, tipped back 30°, and turned
     * `wheelDeg` clockwise (right) as the player sees it, for whichever landscape the page is in.
     */
    const tiltPhone = (wheelDeg: number): Promise<void> =>
      phone.evaluate(async (wheel) => {
        const rad = Math.PI / 180;
        const a = (screen.orientation?.angle ?? 0) * rad;
        const tip = 30 * rad;
        const sr = -Math.sin(wheel * rad) * Math.cos(tip);
        const su = Math.cos(wheel * rad) * Math.cos(tip);
        const up = { x: sr * Math.cos(a) + su * Math.sin(a), y: -sr * Math.sin(a) + su * Math.cos(a), z: Math.sin(tip) };
        const beta = Math.asin(up.y) / rad;
        const gamma = Math.atan2(-up.x, up.z) / rad;
        for (let i = 0; i < 12; i += 1) {
          window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta, gamma, absolute: false }));
          await new Promise((r) => setTimeout(r, 20));
        }
      }, wheelDeg);

    await tiltPhone(0); // calibrates straight ahead
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBe(0);
    await tiltPhone(25);
    await expect.poll(async () => (await snapshot(page)).driveSteer).toBeGreaterThan(0.4);
    expect(await phone.locator("#steer-wheel").evaluate((el) => (el as SVGElement).style.transform)).toMatch(/rotate\(\d/);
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

    // Back to WHEEL: dragging steers again and tilting no longer does.
    await phone.click("#mode-wheel");
    await expect(phone.locator("#tilt-centre")).toBeHidden();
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
