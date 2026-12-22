import { type Browser, devices, expect, type Page, test } from "@playwright/test";

/**
 * Phone linking screen, end to end: the game page (TV) and an emulated phone (Pixel 5)
 * talk through the real phone-link server inside the dev server.
 * The tests serve on 127.0.0.1, so both "devices" are on this computer.
 */

/** Same port as playwright.config.ts (ESCAPE_PORT, default 5173). */
const ORIGIN = `http://127.0.0.1:${Number(process.env.ESCAPE_PORT) || 5173}`;

interface Snapshot {
  x: number;
  z: number;
  speed: number;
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
 * Open the game and wait until the linking screen shows a code. Returns the code and QR address.
 * `path` may carry `?phoneGraceMs=` (dev only) to shorten how long a dropped phone's place is kept.
 */
async function openTv(page: Page, path = "/"): Promise<{ code: string; url: string }> {
  await page.goto(path);
  await expect(page.locator("#pairing")).toHaveAttribute("data-state", "waiting");
  await expect(page.locator("#pairing-qr svg")).toHaveCount(1);
  const code = (await page.locator("#pairing-code").getAttribute("data-code")) ?? "";
  const url = (await page.locator("#pairing-qr").getAttribute("data-url")) ?? "";
  return { code, url };
}

async function openPhone(browser: Browser, url: string): Promise<Page> {
  const context = await browser.newContext({ ...devices["Pixel 5"] });
  const phone = await context.newPage();
  await phone.goto(url);
  return phone;
}

test.describe("phone linking screen", () => {
  test("shows a QR code, the address and a 6-digit code when the game loads", async ({ page }, testInfo) => {
    const problems = watchErrors(page);
    const { code, url } = await openTv(page);

    expect(code).toMatch(/^\d{6}$/);
    await expect(page.locator("#pairing-code")).toHaveText(`${code.slice(0, 3)} ${code.slice(3)}`);
    expect(url).toBe(`${ORIGIN}/controller.html?code=${code}`);
    await expect(page.locator("#pairing-address")).toHaveText(ORIGIN);
    await expect(page.locator("#pairing-expiry")).toHaveText(/New code in \d+ s/);
    await expect(page.locator("#pairing-status")).toHaveText("Waiting for your phone…");
    await expect(page.locator("#start-phone")).toBeDisabled();
    await expect(page.locator("#start-keyboard")).toBeEnabled();
    await expect(page.locator("#pairing-qr")).toBeVisible();

    const path = testInfo.outputPath("pairing-tv.png");
    await page.screenshot({ path });
    await testInfo.attach("pairing-tv", { path, contentType: "image/png" });
    expect(problems).toEqual([]);
  });

  test("the car does not move while the linking screen is showing", async ({ page }) => {
    await openTv(page);
    const before = await snapshot(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(1000);
    await page.keyboard.up("KeyW");
    const after = await snapshot(page);
    expect(after.z).toBe(before.z);
    expect(after.speed).toBe(0);
  });

  test("scanning the QR code pairs the phone, and the game can start with it", async ({ page, browser }, testInfo) => {
    const tvProblems = watchErrors(page);
    const { url } = await openTv(page);

    const phone = await openPhone(browser, url);
    const phoneProblems = watchErrors(phone);
    await expect(phone.locator("#controller")).toHaveAttribute("data-state", "paired");
    // The phone switches to its driving controls.
    await expect(phone.locator("#controls")).toBeVisible();
    await expect(phone.locator("#controller")).toBeHidden();
    // The used code is removed from the phone's address bar.
    expect(phone.url()).toBe(`${ORIGIN}/controller.html`);

    await expect(page.locator("#pairing")).toHaveAttribute("data-state", "connected");
    await expect(page.locator("#pairing-status")).toHaveText("Phone connected. Press Start.");
    await expect(page.locator("#start-phone")).toBeEnabled();
    // The QR code and the code are no longer needed, so they are hidden.
    await expect(page.locator("#pairing-qr")).toBeHidden();
    await expect(page.locator("#pairing-code")).toBeHidden();

    const tvPath = testInfo.outputPath("pairing-tv-connected.png");
    await page.screenshot({ path: tvPath });
    await testInfo.attach("pairing-tv-connected", { path: tvPath, contentType: "image/png" });
    const phonePath = testInfo.outputPath("pairing-phone-connected.png");
    await phone.screenshot({ path: phonePath });
    await testInfo.attach("pairing-phone-connected", { path: phonePath, contentType: "image/png" });

    await page.click("#start-phone");
    await expect(page.locator("#pairing")).toHaveClass(/pairing--hidden/);
    expect(tvProblems).toEqual([]);
    expect(phoneProblems).toEqual([]);
    await phone.context().close();
  });

  test("the phone can type the code by hand, and a wrong code says how many tries are left", async ({ page, browser }, testInfo) => {
    const { code } = await openTv(page);
    const phone = await openPhone(browser, `${ORIGIN}/controller.html`);
    await expect(phone.locator("#controller")).toHaveAttribute("data-state", "enter-code");

    const wrong = code === "000000" ? "111111" : "000000";
    await phone.fill("#code-input", wrong);
    await phone.click("#code-submit");
    await expect(phone.locator("#controller-status")).toContainText("That code is not right");
    await expect(phone.locator("#controller-status")).toContainText("4 tries left");

    const path = testInfo.outputPath("pairing-phone-wrong-code.png");
    await phone.screenshot({ path });
    await testInfo.attach("pairing-phone-wrong-code", { path, contentType: "image/png" });

    await phone.fill("#code-input", code);
    await phone.click("#code-submit");
    await expect(phone.locator("#controller")).toHaveAttribute("data-state", "paired");
    await expect(page.locator("#pairing")).toHaveAttribute("data-state", "connected");
    await phone.context().close();
  });

  test("a second phone is refused while one is connected", async ({ page, browser }) => {
    const { url } = await openTv(page);
    const first = await openPhone(browser, url);
    await expect(first.locator("#controller")).toHaveAttribute("data-state", "paired");
    const second = await openPhone(browser, url);
    await expect(second.locator("#controller")).toHaveAttribute("data-state", "refused");
    await expect(second.locator("#controller-status")).toHaveText("Another phone is already connected to this game.");
    await expect(second.locator("#retry")).toBeVisible();
    await first.context().close();
    await second.context().close();
  });

  test("when the phone leaves, the game waits for it briefly, then shows a new code", async ({ page, browser }) => {
    // The server keeps a dropped phone's place for a grace period (30 s; 1.5 s here) in case it
    // reconnects; only then is a new code shown.
    const { url, code } = await openTv(page, "/?phoneGraceMs=1500");
    const phone = await openPhone(browser, url);
    await expect(page.locator("#pairing")).toHaveAttribute("data-state", "connected");
    await phone.context().close();
    await expect(page.locator("#pairing")).toHaveAttribute("data-state", "reconnecting");
    await expect(page.locator("#pairing-status")).toHaveText("Phone reconnecting…");
    await expect(page.locator("#start-phone")).toBeDisabled();
    await expect(page.locator("#pairing")).toHaveAttribute("data-state", "waiting");
    await expect(page.locator("#pairing-code")).not.toHaveAttribute("data-code", code);
    await expect(page.locator("#start-phone")).toBeDisabled();
  });

  test("when the game closes, the phone says so", async ({ page, browser }) => {
    const { url } = await openTv(page);
    const phone = await openPhone(browser, url);
    await expect(phone.locator("#controller")).toHaveAttribute("data-state", "paired");
    await page.close();
    await expect(phone.locator("#controller")).toHaveAttribute("data-state", "host-left");
    await expect(phone.locator("#controller-status")).toContainText("The game was closed");
    await phone.context().close();
  });

  test("Enter starts with the keyboard, and then the car drives", async ({ page }) => {
    await openTv(page);
    await page.keyboard.press("Enter");
    await expect(page.locator("#pairing")).toHaveClass(/pairing--hidden/);
    await page.keyboard.down("KeyW");
    // The first W press cranks the engine (about 0.9 s) before the car moves, and software
    // rendering runs at a few FPS, so wait for speed, not time.
    await expect.poll(async () => (await snapshot(page)).speed, { timeout: 30_000 }).toBeGreaterThan(3);
    await page.keyboard.up("KeyW");
  });
});
