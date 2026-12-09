import { test, expect } from "@playwright/test";

// 「最新へ」 must disappear once the latest message is on screen, and
// come back when the reader scrolls up. Mocked ai-gas, dummy session.
test("ai staging to-latest button hides at the bottom of a long thread", async ({ page }) => {
  const MESSAGES = Array.from({ length: 30 }, (_, i) => ({
    round: Math.floor(i / 2) + 1,
    direction: i % 2 === 0 ? "out" : "in",
    text: `ダミーのメッセージ ${i + 1} です。スクロールが必要な長い会話にするための本文です。`,
    at: "2026-11-25T01:00:00.000Z",
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const action = new URL(route.request().url()).searchParams.get("action");
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: [{
          id: "h-1", status: "replied", round: 15,
          created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
          title: "最新へ非表示の会話", preview: "プレビュー",
        }],
      });
    }
    if (action === "result") {
      return json({
        ok: true, id: "h-1", status: "replied", round: 15, title: "最新へ非表示の会話",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        messages: MESSAGES,
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  await page.goto("/ai/staging/");
  await page.getByRole("tab", { name: "依頼" }).click();
  await page.locator(".nav-menu, .req-sidebar").first().waitFor();
  const menu = page.locator(".nav-menu");
  if (await menu.count()) await menu.click();
  await page.locator(".request-row").click();
  await expect(page.locator(".bubble").last()).toBeVisible();

  const button = page.locator(".to-latest");
  // Up in the middle of the thread: shown.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(button).toBeVisible();

  // Scroll by wheel/touch-like steps to the very bottom of the page: hidden.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(button).toHaveCount(0);

  // Scrolling back up brings it back.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(button).toBeVisible();

  // Tapping it hides it again.
  await button.click();
  await expect(button).toHaveCount(0);
});
