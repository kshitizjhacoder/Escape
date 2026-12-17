import { type Browser, devices, expect, type Page, test } from "@playwright/test";

/**
 * The direct WebRTC link between the phone and the game, end to end in real browsers:
 * the game page plus an emulated Pixel 5 held sideways, through the real phone-link server.
 */

interface Snapshot {
  speed: number;
  started: boolean;
  phoneFresh: boolean;
  phoneTransport: "webrtc" | "websocket" | null;
  phoneDirect: boolean;
  phoneDelayMs: number | null;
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

/** Open the game, pair a phone from the QR link, and start with the phone. */
async function startWithPhone(page: Page, browser: Browser, options: { noWebRtc?: boolean } = {}): Promise<Page> {
  await page.goto("/");
  await expect(page.locator("#pairing-qr svg")).toHaveCount(1);
  const url = (await page.locator("#pairing-qr").getAttribute("data-url")) ?? "";
  const context = await browser.newContext({ ...devices["Pixel 5 landscape"] });
  if (options.noWebRtc) {
    // A phone browser without WebRTC (or a network that blocks it).
    await context.addInitScript(() => {
      delete (window as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection;
    });
  }
  const phone = await context.newPage();
  await phone.goto(url);
  await expect(phone.locator("#controls")).toBeVisible();
  await page.click("#start-phone");
  await expect.poll(async () => (await snapshot(page)).started).toBe(true);
  return phone;
}

async function holdGas(phone: Page): Promise<void> {
  const box = await phone.locator("#pedal-gas").boundingBox();
  if (!box) throw new Error("GAS pedal not visible");
  await phone.locator("#pedal-gas").dispatchEvent("pointerdown", {
    pointerId: 2,
    pointerType: "touch",
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
    bubbles: true,
  });
}

async function phoneTransport(phone: Page): Promise<string> {
  return phone.evaluate(() => (window as unknown as { __ESCAPE_PHONE__: { transport: () => string } }).__ESCAPE_PHONE__.transport());
}

test.describe("direct phone link (WebRTC)", () => {
  test("the phone's controls go direct over WebRTC, and the game shows the delay", async ({ page, browser }, testInfo) => {
    const tvProblems = watchErrors(page);
    const phone = await startWithPhone(page, browser);
    const phoneProblems = watchErrors(phone);

    await expect.poll(async () => (await snapshot(page)).phoneDirect, { timeout: 15_000 }).toBe(true);
    await expect.poll(() => phoneTransport(phone)).toBe("webrtc");
    await expect(phone.locator("#link-text")).toContainText("direct (WebRTC)");

    await holdGas(phone);
    await expect.poll(async () => (await snapshot(page)).phoneTransport, { timeout: 10_000 }).toBe("webrtc");
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(2);
    // The game pings the phone every second over the direct link.
    await expect.poll(async () => (await snapshot(page)).phoneDelayMs, { timeout: 10_000 }).not.toBeNull();
    const s = await snapshot(page);
    expect(s.phoneDelayMs).toBeLessThan(1000);
    await expect(page.locator("#input-chip")).toHaveText(/^Phone · WebRTC · \d+ ms$/);

    const path = testInfo.outputPath("webrtc-chip.png");
    await page.screenshot({ path });
    await testInfo.attach("webrtc-chip", { path, contentType: "image/png" });
    const phonePath = testInfo.outputPath("webrtc-phone.png");
    await phone.screenshot({ path: phonePath });
    await testInfo.attach("webrtc-phone", { path: phonePath, contentType: "image/png" });

    expect(tvProblems).toEqual([]);
    expect(phoneProblems).toEqual([]);
    await phone.context().close();
  });

  test("a phone without WebRTC uses the WebSocket, and still drives", async ({ page, browser }) => {
    const phone = await startWithPhone(page, browser, { noWebRtc: true });
    await expect(phone.locator("#link-text")).toContainText("WebSocket");
    await holdGas(phone);
    await expect.poll(async () => (await snapshot(page)).phoneTransport, { timeout: 10_000 }).toBe("websocket");
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(2);
    expect((await snapshot(page)).phoneDirect).toBe(false);
    await expect(page.locator("#input-chip")).toHaveText(/^Phone · WebSocket( · \d+ ms)?$/);
    await phone.context().close();
  });

  test("if the direct link drops mid-game, the controls carry on over the WebSocket", async ({ page, browser }) => {
    const phone = await startWithPhone(page, browser);
    await holdGas(phone);
    await expect.poll(async () => (await snapshot(page)).phoneTransport, { timeout: 15_000 }).toBe("webrtc");
    await expect.poll(async () => (await snapshot(page)).driveThrottle, { timeout: 10_000 }).toBe(1);

    await phone.evaluate(() =>
      (window as unknown as { __ESCAPE_PHONE__: { closeDirectLink: () => void } }).__ESCAPE_PHONE__.closeDirectLink(),
    );
    await expect.poll(async () => (await snapshot(page)).phoneTransport, { timeout: 10_000 }).toBe("websocket");
    await expect(phone.locator("#link-text")).toContainText("WebSocket");
    // The pedal is still held, and the game still gets it: no pause, no neutral. (The game's
    // throttle is read from its last frame, which can lag at the test machine's frame rate.)
    await expect.poll(async () => (await snapshot(page)).driveThrottle, { timeout: 10_000 }).toBe(1);
    for (let i = 0; i < 4; i += 1) {
      await page.waitForTimeout(500);
      const s = await snapshot(page);
      expect(s.phoneFresh).toBe(true);
      expect(s.driveThrottle).toBe(1);
      expect(s.started).toBe(true);
      expect(s.phoneTransport).toBe("websocket");
    }
    await phone.context().close();
  });
});
