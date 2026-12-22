import { type Browser, devices, expect, type Page, test } from "@playwright/test";

/**
 * The phone getting its place back after its connection drops (screen lock, app switch, Wi-Fi
 * blip), end to end: game page plus an emulated Pixel 5 held sideways, through the real
 * phone-link server.
 *
 * The phone's dev hook `__ESCAPE_PHONE__.dropLink(holdMs)` closes its WebSocket as if the
 * network dropped it and keeps it from reconnecting for `holdMs`, so the "reconnecting" state
 * can be seen. `?phoneGraceMs=` on the game page (dev server only) shortens how long the server
 * keeps a dropped phone's place (30 s normally).
 */

interface Snapshot {
  speed: number;
  started: boolean;
  phoneFresh: boolean;
  phoneLink: string;
  driveThrottle: number;
}

interface PhoneHook {
  dropLink: (holdMs?: number) => void;
  view: () => string;
  hasResumeToken: () => boolean;
  transport: () => "webrtc" | "websocket";
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const debug = window.__ESCAPE_DEBUG__;
    if (!debug) throw new Error("debug hook missing (is this a dev build?)");
    return debug.snapshot() as unknown as Snapshot;
  });
}

async function dropLink(phone: Page, holdMs: number): Promise<void> {
  await phone.evaluate((ms) => {
    const hook = (window as unknown as { __ESCAPE_PHONE__?: PhoneHook }).__ESCAPE_PHONE__;
    if (!hook) throw new Error("phone dev hook missing (is this a dev build?)");
    hook.dropLink(ms);
  }, holdMs);
}

async function phoneView(phone: Page): Promise<string> {
  return phone.evaluate(() => (window as unknown as { __ESCAPE_PHONE__: PhoneHook }).__ESCAPE_PHONE__.view());
}

function watchErrors(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  return problems;
}

/** Open the game (at `path`), pair a phone from the QR link, and start with the phone. */
async function startWithPhone(page: Page, browser: Browser, path = "/"): Promise<{ phone: Page; url: string }> {
  await page.goto(path);
  await expect(page.locator("#pairing-qr svg")).toHaveCount(1);
  const url = (await page.locator("#pairing-qr").getAttribute("data-url")) ?? "";
  const context = await browser.newContext({ ...devices["Pixel 5 landscape"] });
  const phone = await context.newPage();
  await phone.goto(url);
  await expect(phone.locator("#controls")).toBeVisible();
  await page.click("#start-phone");
  await expect.poll(async () => (await snapshot(page)).started).toBe(true);
  return { phone, url };
}

async function press(phone: Page, selector: string, pointerId: number): Promise<void> {
  const box = await phone.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} is not visible`);
  await phone.locator(selector).dispatchEvent("pointerdown", {
    pointerId,
    pointerType: "touch",
    isPrimary: pointerId === 1,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
    bubbles: true,
  });
}

async function release(phone: Page, selector: string, pointerId: number): Promise<void> {
  await phone.locator(selector).dispatchEvent("pointerup", { pointerId, pointerType: "touch", bubbles: true });
}

test.describe("phone reconnects after a drop", () => {
  test("a short drop: the game keeps running with a notice, the phone resumes by itself and drives again", async ({
    page,
    browser,
  }, testInfo) => {
    const tvProblems = watchErrors(page);
    const { phone, url } = await startWithPhone(page, browser);
    const phoneProblems = watchErrors(phone);

    await press(phone, "#pedal-gas", 2);
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(3);
    expect(await phone.evaluate(() => (window as unknown as { __ESCAPE_PHONE__: PhoneHook }).__ESCAPE_PHONE__.hasResumeToken())).toBe(true);

    // The phone's connection drops and it stays offline for 5 s.
    await dropLink(phone, 5000);

    // Game: a small notice, NOT the linking screen; it stays started and the car goes neutral.
    await expect(page.locator("#phone-notice")).toBeVisible();
    await expect(page.locator("#phone-notice")).toContainText("Phone reconnecting");
    await expect(page.locator("#pairing")).toHaveClass(/pairing--hidden/);
    await expect.poll(async () => (await snapshot(page)).phoneLink).toBe("reconnecting");
    expect((await snapshot(page)).started).toBe(true);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(0);

    // Phone: "Reconnecting…" over the controls, which are released.
    await expect(phone.locator("#reconnecting")).toBeVisible();
    await expect(phone.locator("#controls")).toBeVisible();
    await expect(phone.locator("#pedal-gas")).not.toHaveClass(/is-pressed/);
    expect(await phoneView(phone)).toBe("reconnecting");

    const tvPath = testInfo.outputPath("reconnect-tv-notice.png");
    await page.screenshot({ path: tvPath });
    await testInfo.attach("reconnect-tv-notice", { path: tvPath, contentType: "image/png" });
    const phonePath = testInfo.outputPath("reconnect-phone-overlay.png");
    await phone.screenshot({ path: phonePath });
    await testInfo.attach("reconnect-phone-overlay", { path: phonePath, contentType: "image/png" });

    // While the phone is away its place is kept: another phone with the same code is refused.
    const otherContext = await browser.newContext({ ...devices["Pixel 5"] });
    const other = await otherContext.newPage();
    await other.goto(url);
    await expect(other.locator("#controller")).toHaveAttribute("data-state", "refused");
    await expect(other.locator("#controller-status")).toHaveText("Another phone is already connected to this game.");
    await otherContext.close();

    // The phone comes back by itself: controls return, the notice goes away, nothing paused.
    await expect(phone.locator("#reconnecting")).toBeHidden({ timeout: 15_000 });
    expect(await phoneView(phone)).toBe("paired");
    await expect(phone.locator("#controls")).toBeVisible();
    await expect(page.locator("#phone-notice")).toBeHidden();
    await expect.poll(async () => (await snapshot(page)).phoneLink).toBe("connected");
    await expect(page.locator("#pairing")).toHaveClass(/pairing--hidden/);
    expect((await snapshot(page)).started).toBe(true);

    // And it drives again with GAS.
    await release(phone, "#pedal-gas", 2);
    await press(phone, "#pedal-gas", 3);
    await expect(phone.locator("#pedal-gas")).toHaveClass(/is-pressed/);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(1);
    await expect.poll(async () => (await snapshot(page)).phoneFresh).toBe(true);
    await release(phone, "#pedal-gas", 3);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(0);

    expect(tvProblems).toEqual([]);
    expect(phoneProblems).toEqual([]);
    await phone.context().close();
  });

  test("a drop longer than the grace period: the game pauses with a new code, the phone asks for it", async ({
    page,
    browser,
  }) => {
    // Grace period shortened to 1.5 s (dev only); the phone stays offline for 4 s.
    const { phone } = await startWithPhone(page, browser, "/?phoneGraceMs=1500");
    await press(phone, "#pedal-gas", 2);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(1);

    await dropLink(phone, 4000);
    await expect(page.locator("#phone-notice")).toBeVisible();
    await expect(page.locator("#pairing")).toHaveClass(/pairing--hidden/);

    // Grace period over: paused, linking screen with a new code.
    await expect(page.locator("#pairing")).not.toHaveClass(/pairing--hidden/);
    await expect(page.locator("#pairing-notice")).toContainText("Phone disconnected");
    await expect(page.locator("#phone-notice")).toBeHidden();
    await expect.poll(async () => (await snapshot(page)).started).toBe(false);
    await expect(page.locator("#pairing")).toHaveAttribute("data-state", "waiting");

    // The phone comes back too late: its token no longer works, so it asks for the new code.
    await expect(phone.locator("#controller")).toHaveAttribute("data-state", "enter-code", { timeout: 15_000 });
    await expect(phone.locator("#controller-status")).toContainText("stopped waiting");
    await expect(phone.locator("#reconnecting")).toBeHidden();
    expect(await phone.evaluate(() => (window as unknown as { __ESCAPE_PHONE__: PhoneHook }).__ESCAPE_PHONE__.hasResumeToken())).toBe(false);

    // Typing the new code pairs it again.
    const code = (await page.locator("#pairing-code").getAttribute("data-code")) ?? "";
    await phone.fill("#code-input", code);
    await phone.click("#code-submit");
    await expect(phone.locator("#controller")).toHaveAttribute("data-state", "paired");
    await expect(page.locator("#pairing")).toHaveAttribute("data-state", "connected");
    await phone.context().close();
  });

  test("reloading the phone page mid-game resumes without a new code", async ({ page, browser }) => {
    const { phone } = await startWithPhone(page, browser);
    await phone.reload();
    // The reloaded page finds its resume token (sessionStorage) and gets its place back.
    await expect(phone.locator("#controls")).toBeVisible({ timeout: 15_000 });
    await expect(phone.locator("#reconnecting")).toBeHidden({ timeout: 15_000 });
    await expect.poll(async () => (await snapshot(page)).phoneLink).toBe("connected");
    await expect(page.locator("#pairing")).toHaveClass(/pairing--hidden/);
    expect((await snapshot(page)).started).toBe(true);

    await press(phone, "#pedal-gas", 2);
    await expect.poll(async () => (await snapshot(page)).driveThrottle).toBe(1);
    await release(phone, "#pedal-gas", 2);
    await phone.context().close();
  });
});
