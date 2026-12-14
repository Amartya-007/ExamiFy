import assert from "node:assert/strict";
import { chromium } from "playwright-core";

export async function checkPublic(origin) {
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    page.setDefaultTimeout(7000);
    const measurements = [];
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.includes("speed-insights")) {
        measurements.push(url.pathname);
        return route.fulfill({ status: 204 });
      }
      return route.continue();
    });
    await page.goto(origin);
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    await page.locator("link[rel=canonical]").waitFor({ state: "attached" });
    assert.equal(await page.locator("link[rel=canonical]").count(), 1);
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 812 });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        "home overflow at " + width,
      );
    }
    const choice = page.getByRole("button", { name: /Performance measurement/ });
    await choice.waitFor();
    assert.equal(await choice.getAttribute("aria-pressed"), "false");
    assert.equal(measurements.length, 0);
    await choice.focus();
    await page.keyboard.press("Space");
    await page.locator('#performance-choice[aria-pressed="true"]').waitFor();
    await Promise.all([page.waitForEvent("load"), choice.press("Enter")]);
    await page.locator('#performance-choice[aria-pressed="false"]').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("examify-performance-v1")), "no");
    await page.goto(origin + "/auth/mfa");
    await page.waitForURL(origin + "/sign-in");
    await page.goto(origin + "/missing-page");
    const home = page.getByRole("link", { name: /back to home|go home|return home/i });
    await home.waitFor();
    await home.press("Enter");
    await page.waitForURL(origin + "/");
    console.log("Public browser checks passed", browser.version());
  } finally {
    await browser.close();
  }
}
