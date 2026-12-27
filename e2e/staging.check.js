import { test, expect } from "@playwright/test";

// Cutover runs use a local preview and never send browser requests to a live
// backend. Per-page synthetic fixtures take precedence over this context route.
test.beforeEach(async ({ context, baseURL }) => {
  if (!baseURL?.startsWith("http://127.0.0.1:")) return;
  const loopback = new URL(baseURL).origin;
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === loopback) return route.continue();
    if (url.origin === "https://accounts.google.com" && url.pathname === "/gsi/client") {
      return route.fulfill({ contentType: "text/javascript", body: "" });
    }
    if (url.origin === "https://fonts.googleapis.com" && url.pathname === "/css2") {
      return route.fulfill({ contentType: "text/css", body: "" });
    }
    return route.abort();
  });
});

// 依頼タブへ移り、一覧を見られる状態にする。スマホ幅では一覧は
// ☰ のドロワーなので開く。PC幅では左のサイドバーがそのまま見える。
async function openRequests(page) {
  await page.getByRole("tab", { name: "依頼" }).click();
  await page.locator(".nav-menu, .req-sidebar").first().waitFor();
  const menu = page.locator(".nav-menu");
  if (await menu.count()) await menu.click();
}

// 完全ロード (リロード・戻る・深リンクへの直接遷移) の直後に
// 「アプリが起動した」ことだけを短く確かめる。ホスティング側の
// 失敗 (空の404ボディ等) ではアプリが無言で起動せず、後続の UI
// 検証が原因の分からないタイムアウトで落ちる。起動の確認を分けて
// 環境起因とアプリ起因を区別できるようにする (2026-12-14 の失敗)。
async function expectAppBooted(page) {
  await expect(page.locator("#app > *").first()).toBeAttached({ timeout: 5000 });
}

// ai staging gate: the staging preview must load, show the STAGING
// banner, and render the sign-in gate without console errors. Login is
// not performed here (read-only check): with no session the sign-in
// gate is the expected first screen.
test("ai staging page loads with banner and sign-in gate", async ({ page }) => {
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(String(err)));

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  await expect(page.getByText("STAGING")).toBeVisible();
  await expect(page.locator(".brand-name")).toHaveText("AI");
  await expect(page.getByText("Googleログインが必要です")).toBeVisible();
  const footer = page.locator(".site-footer");
  await expect(footer).toBeVisible();
  const topLink = footer.getByRole("link", { name: /トップ/ });
  await expect(topLink).toHaveAttribute("href", "https://freddiefujiwara.com/");
  await expect(footer.locator(".copy")).toContainText("freddiefujiwara.com");
  await expect(footer.locator(".copy")).toContainText("©");
  expect(errors).toEqual([]);
});

// All ai-gas requests stay in the browser fixture. In particular, clicking
// Send never contacts Google Apps Script or sends a message to Instinct.
test("ai staging chat: send, server acceptance and polled reply", async ({ page }) => {
  const id = "e2e-send-1";
  const prompt = "送信から返信表示までの確認";
  const reply = "自動更新で表示されたテスト返信";
  const at = "2026-11-25T03:00:00.000Z";
  const path = new RegExp(`/ai/staging/${id}/instinct$`);
  let accept;
  const acceptance = new Promise((resolve) => { accept = resolve; });
  let request;
  let replyReady = false;
  let pendingReads = 0;
  const sends = [];

  // The seeded test session needs neither Google Sign-In nor external fonts.
  await page.route(/^https:\/\/(?:accounts\.google\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) => route.abort());
  await page.clock.install({ time: new Date(at) });
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const params = new URL(req.url()).searchParams;
    const body = req.method() === "POST" ? req.postDataJSON() : null;
    const action = body?.action ?? params.get("action");
    const json = (payload) => route.fulfill({ json: payload });

    if (action === "ask") {
      sends.push(body);
      await acceptance;
      request = {
        id, engine: body.engine, status: "pending", round: 1,
        created_at: at, last_activity_at: at, title: "送信テスト", preview: body.prompt,
      };
      return json({ ok: true, id, engine: request.engine, status: "pending", round: 1 });
    }
    if (action === "list") {
      return json({ ok: true, requests: request && !params.has("kind") ? [request] : [] });
    }
    if (action === "result" && request && params.get("id") === id) {
      const messages = [{ round: 1, direction: "out", text: request.preview, at }];
      if (replyReady) {
        messages.push({
          round: 1, direction: "in", text: reply,
          at: "2026-11-25T03:00:05.000Z", msg_id: "e2e-reply-1",
        });
      } else {
        pendingReads += 1;
      }
      return json({ ok: true, ...request, status: replyReady ? "replied" : "pending", messages });
    }
    if (action === "mark_read" && body?.id === id) return json({ ok: true, id });
    return json({ ok: false, error: "unexpected fixture request" });
  });

  await page.goto("/ai/staging/");
  await page.getByRole("tab", { name: "依頼" }).click();
  await expect(page).toHaveURL(/\/ai\/staging\/new\/instinct$/);
  const sent = page.locator(".messages .bubble.out");
  const received = page.locator(".messages .bubble.in");
  const delivery = sent.getByRole("status");
  const replyWait = page.locator(".pending-note");
  const chip = page.locator(".thread-status");

  try {
    await page.locator(".composer textarea").fill(prompt);
    await page.locator(".composer button[type=submit]").click();
    await expect(sent).toContainText(prompt);
    await expect(sent).toHaveClass(/send-pending/);
    await expect(delivery).toHaveText("送信中");
    await expect(page.locator(".send-pending-pill")).toHaveCount(0);
    await expect(chip).toHaveCount(0);
    await expect(replyWait).toHaveCount(0);
    await expect(received).toHaveCount(0);
    await expect.poll(() => sends).toEqual([
      { action: "ask", engine: "instinct", prompt, sessionToken: "e2e-dummy-session" },
    ]);
  } finally {
    accept();
  }

  await expect(page).toHaveURL(path);
  await expect(delivery).toHaveCount(0);
  await expect(sent).not.toHaveClass(/send-pending/);
  await expect(replyWait).toBeVisible();
  await expect(chip).toHaveText("送信済み");
  await expect.poll(() => pendingReads).toBeGreaterThan(0);
  await expect(received).toHaveCount(0);

  replyReady = true;
  await page.clock.runFor(6_000);
  await expect(received.locator(".md-body")).toHaveText(reply);
  await expect(chip).toHaveText("返信あり");
  await expect(sent).toHaveCount(1);

  const reloadedResult = page.waitForResponse((response) => {
    const params = new URL(response.url()).searchParams;
    return response.ok() && params.get("action") === "result" && params.get("id") === id;
  });
  await page.reload();
  await reloadedResult;
  await expectAppBooted(page);
  await expect(page).toHaveURL(path);
  await expect(received.locator(".md-body")).toHaveText(reply);
  await expect(sent).toHaveCount(1);
  expect(sends).toHaveLength(1);
});

// Logged-in flows cannot use a real Google sign-in in CI, so this test
// seeds a dummy session in localStorage (staging key) and mocks every
// ai-gas /exec call with page.route. The API URL is baked in at build
// time, but it always points at script.google.com/macros/..., so one
// route pattern captures list/result (GET) and rename/delete (POST)
// regardless of which deployment the build was pointed at. All data
// below is dummy data. The result response is held on a gate promise
// (not a sleep) so the loading UI check is deterministic.
test("ai staging mocked session: titles, loading UI, rename and delete", async ({ page }) => {
  const state = {
    requests: [
      {
        id: "e2e-1", status: "replied", round: 1,
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        title: "", preview: "最初の依頼文のプレビュー",
      },
      {
        id: "e2e-2", status: "replied", round: 2,
        created_at: "2026-11-25T02:00:00.000Z", last_activity_at: "2026-11-25T02:05:00.000Z",
        title: "付けた名前の会話", preview: "二件目のプレビュー",
      },
    ],
  };
  const sent = [];
  let releaseResult;
  const resultGate = new Promise((resolve) => { releaseResult = resolve; });
  const gateTimer = setTimeout(() => releaseResult(), 20000);

  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
  });

  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    let body = null;
    if (req.method() === "POST") {
      try {
        body = JSON.parse(req.postData() || "{}");
        action = body.action;
      } catch {
        // keep the GET-derived action (null for POSTs)
      }
    }
    sent.push({ method: req.method(), action, body });
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") return json({ ok: true, requests: state.requests });
    if (action === "result") {
      await resultGate;
      const r = state.requests.find((x) => x.id === url.searchParams.get("id"));
      if (!r) return json({ ok: false, error: "request not found" });
      return json({
        ok: true, id: r.id, status: r.status, round: r.round, title: r.title,
        created_at: r.created_at, last_activity_at: r.last_activity_at,
        messages: [
          { round: 1, direction: "out", text: "こんにちは、これはモックの依頼です", at: "2026-11-25T01:00:00.000Z" },
          { round: 1, direction: "in", text: "モックの返信です", at: "2026-11-25T01:05:00.000Z" },
        ],
      });
    }
    if (action === "rename") {
      const r = state.requests.find((x) => x.id === body.id);
      if (r) r.title = body.title || "";
      return json({ ok: true, id: body.id, title: body.title || "" });
    }
    if (action === "delete") {
      state.requests = state.requests.filter((x) => x.id !== body.id);
      return json({ ok: true, id: body.id });
    }
    return json({ ok: false, error: "unknown action" });
  });

  page.on("dialog", (dialog) => dialog.accept());

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);

  // The default screen is the translate panel; the 依頼 tab leads to the list.
  await openRequests(page);

  // List: an unnamed conversation shows its preview, a named one its title.
  await expect(page.locator(".req-title", { hasText: "最初の依頼文のプレビュー" })).toBeVisible();
  await expect(page.locator(".req-title", { hasText: "付けた名前の会話" })).toBeVisible();

  // Opening the thread holds on the gated result: the loading UI shows
  // and the composer is disabled until the response is released.
  await page
    .locator(".request-item", { hasText: "最初の依頼文のプレビュー" })
    .locator(".request-row")
    .click();
  await expect(page.locator(".thread-loading")).toContainText("読み込んでいます");
  await expect(page.locator(".composer textarea")).toBeDisabled();
  releaseResult();
  clearTimeout(gateTimer);
  await expect(page.getByText("モックの返信です")).toBeVisible();
  await expect(page.locator(".thread-loading")).toHaveCount(0);
  await expect(page.locator(".composer textarea")).toBeEnabled();

  // Rename from the thread: Enter saves and a rename request is sent.
  // The conversation header has no rename/delete buttons any more: both
  // live in the row's ⋯ menu.
  const openMenuOf = async (text) => {
    if (await page.locator(".nav-menu").count()) await page.locator(".nav-menu").click();
    const row = page.locator(".request-item", { hasText: text });
    await row.locator(".row-menu summary").click();
    return row;
  };
  await expect(page.locator(".thread-head").getByRole("button")).toHaveCount(0);
  const renameRow = await openMenuOf("最初の依頼文のプレビュー");
  await renameRow.getByRole("button", { name: "名前を変更" }).click();
  await page.locator(".title-input").fill("新しい名前");
  await page.locator(".title-input").press("Enter");
  await expect(page.locator(".thread-title")).toHaveText("新しい名前");
  expect(
    sent.some((s) => s.action === "rename" && s.body && s.body.id === "e2e-1" && s.body.title === "新しい名前"),
  ).toBeTruthy();

  // Delete from the thread: the confirmation expands inline (no
  // browser dialog). Cancel closes it without sending anything;
  // confirming sends the delete and returns to the list without
  // the deleted item.
  await (await openMenuOf("新しい名前")).getByRole("button", { name: "削除", exact: true }).click();
  await expect(page.locator(".thread-actions .delete-confirm")).toContainText("この会話を削除しますか");
  await page
    .locator(".thread-actions .delete-confirm")
    .getByRole("button", { name: "キャンセル" })
    .click();
  await expect(page.locator(".thread-actions .delete-confirm")).toHaveCount(0);
  expect(sent.some((s) => s.action === "delete")).toBeFalsy();
  await (await openMenuOf("新しい名前")).getByRole("button", { name: "削除", exact: true }).click();
  await page
    .locator(".thread-actions .delete-confirm")
    .getByRole("button", { name: "本当に削除" })
    .click();
  await expect(page.locator(".req-title", { hasText: "付けた名前の会話" })).toBeVisible();
  await expect(page.locator(".req-title", { hasText: "新しい名前" })).toHaveCount(0);
  expect(sent.some((s) => s.action === "delete" && s.body && s.body.id === "e2e-1")).toBeTruthy();

  // Delete from the list as well (same two-step inline
  // confirmation): the last item goes and the empty state shows.
  const lastItem = page.locator(".request-item", { hasText: "付けた名前の会話" });
  // Delete lives in the row's ⋯ menu (same on PC and phone).
  await expect(lastItem.getByRole("button", { name: "削除", exact: true })).toBeHidden();
  await lastItem.locator(".row-menu summary").click();
  await lastItem.getByRole("button", { name: "削除", exact: true }).click();
  // Once the confirmation opens, the row no longer shows the title,
  // so a hasText filter cannot find it anymore. Only one item is
  // left at this point: address it directly.
  const onlyItem = page.locator(".request-item");
  await expect(onlyItem.locator(".delete-confirm")).toContainText("この会話を削除しますか");
  await onlyItem
    .locator(".delete-confirm")
    .getByRole("button", { name: "本当に削除" })
    .click();
  await expect(page.getByText("まだ会話がありません")).toBeVisible();
  expect(sent.some((s) => s.action === "delete" && s.body && s.body.id === "e2e-2")).toBeTruthy();
});

test("ai staging header keeps the brand on one line at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  const box = await page.locator(".brand-name").boundingBox();
  expect(box).not.toBeNull();
  expect(box.height).toBeLessThan(30);
});

// Regression: long conversation titles used to overflow the viewport
// at phone width (the row button could not shrink below the title's
// min-content). With the same mocked-session setup as above, a list
// holding very long dummy titles must stay inside a 390px viewport:
// no horizontal scrolling, and every title / row box inside the
// viewport with the ellipsis engaged. The thread header title is
// checked the same way.
test("ai staging long titles do not overflow at phone width", async ({ page }) => {
  const LONG =
    "これはとても長いダミーの会話タイトルです。画面幅に収まるかどうかを確認するための文字列で、まだまだ続きます。";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: [
          {
            id: "long-1", status: "replied", round: 1,
            created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
            title: "", preview: LONG,
          },
          {
            id: "long-2", status: "pending", round: 3,
            created_at: "2026-11-25T02:00:00.000Z", last_activity_at: "2026-11-25T02:05:00.000Z",
            title: LONG, preview: "短いプレビュー",
          },
        ],
      });
    }
    if (action === "result") {
      const id = url.searchParams.get("id");
      return json({
        ok: true, id, status: "replied", round: 1, title: LONG,
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        messages: [
          { round: 1, direction: "out", text: LONG, at: "2026-11-25T01:00:00.000Z" },
          { round: 1, direction: "in", text: "モックの返信です", at: "2026-11-25T01:05:00.000Z" },
        ],
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  // The default screen is the translate panel; the 依頼 tab leads to the list.
  await openRequests(page);
  await expect(page.locator(".req-title").first()).toBeVisible();

  // No horizontal overflow anywhere in the document.
  const listOverflow = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(listOverflow.scrollWidth).toBeLessThanOrEqual(listOverflow.innerWidth);

  // Every row and title box stays inside the viewport.
  const items = page.locator(".request-item");
  await expect(items).toHaveCount(2);
  for (let i = 0; i < 2; i++) {
    const itemBox = await items.nth(i).boundingBox();
    expect(itemBox).not.toBeNull();
    expect(itemBox.x + itemBox.width).toBeLessThanOrEqual(390);
    const titleBox = await items.nth(i).locator(".req-title").boundingBox();
    expect(titleBox).not.toBeNull();
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(390);
  }

  // The thread header with the same long title also stays inside.
  await items.first().locator(".request-row").click();
  await expect(page.getByText("モックの返信です")).toBeVisible();
  const threadOverflow = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(threadOverflow.scrollWidth).toBeLessThanOrEqual(threadOverflow.innerWidth);
  const threadTitleBox = await page.locator(".thread-title").boundingBox();
  expect(threadTitleBox).not.toBeNull();
  expect(threadTitleBox.x + threadTitleBox.width).toBeLessThanOrEqual(390);
});

// Opening a thread from the list lands at the bottom (latest
// message), like a chat screen. The mocked conversation is far
// taller than the viewport, so after the (gated) load completes the
// page must be scrolled to the bottom and the last message must be
// inside the viewport. Polling refreshes do not re-scroll (only the
// initial open does), which this test does not need to simulate.
test("ai staging opening a thread scrolls to the latest message", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: [
          {
            id: "scroll-1", status: "replied", round: 15,
            created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T03:00:00.000Z",
            title: "長い会話", preview: "長い会話のプレビュー",
          },
        ],
      });
    }
    if (action === "result") {
      const messages = [];
      for (let i = 1; i <= 30; i++) {
        messages.push({
          round: i,
          direction: i % 2 === 1 ? "out" : "in",
          text: i === 30 ? "最後のメッセージです" : `ダミーメッセージ ${i} 番目です`,
          at: "2026-11-25T01:00:00.000Z",
        });
      }
      return json({
        ok: true, id: "scroll-1", status: "replied", round: 15, title: "長い会話",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T03:00:00.000Z",
        messages,
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  // The default screen is the translate panel; the 依頼 tab leads to the list.
  await openRequests(page);
  await page.locator(".request-item").first().locator(".request-row").click();
  await expect(page.getByText("最後のメッセージです")).toBeAttached();

  // The page is scrolled to (within a few px of) the bottom...
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const el = document.documentElement;
        return el.scrollHeight - (window.scrollY + window.innerHeight);
      }),
    )
    .toBeLessThanOrEqual(4);

  // ...and the last message's box is inside the viewport.
  const lastBox = await page.locator(".bubble").last().boundingBox();
  expect(lastBox).not.toBeNull();
  expect(lastBox.y).toBeGreaterThanOrEqual(0);
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(844);
});

// Per-thread URLs: opening a conversation from the list rewrites
// the URL to /ai/staging/<id>, a reload (or a direct visit to
// that URL) reopens the same conversation, and the browser back
// button returns to the list URL. Same mocked-session setup as
// above; all data is dummy data.
test("ai staging per-thread URLs: open, reload, back and deep link", async ({ page }) => {
  const requests = [
    {
      id: "route-1", status: "replied", round: 1,
      created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
      title: "ルート確認用の会話1", preview: "一件目のプレビュー",
    },
    {
      id: "route-2", status: "replied", round: 1,
      created_at: "2026-11-25T02:00:00.000Z", last_activity_at: "2026-11-25T02:05:00.000Z",
      title: "ルート確認用の会話2", preview: "二件目のプレビュー",
    },
  ];
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") return json({ ok: true, requests });
    if (action === "result") {
      const r = requests.find((x) => x.id === url.searchParams.get("id"));
      if (!r) return json({ ok: false, error: "request not found" });
      return json({
        ok: true, id: r.id, status: r.status, round: r.round, title: r.title,
        created_at: r.created_at, last_activity_at: r.last_activity_at,
        messages: [
          { round: 1, direction: "out", text: `${r.id} への依頼です`, at: r.created_at },
          { round: 1, direction: "in", text: `${r.id} への返信です`, at: r.last_activity_at },
        ],
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  // Open from the list: the URL becomes the thread URL.
  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  // The default screen is the translate panel; the 依頼 tab leads to the list.
  await openRequests(page);
  await page
    .locator(".request-item", { hasText: "ルート確認用の会話1" })
    .locator(".request-row")
    .click();
  await expect(page.getByText("route-1 への返信です")).toBeVisible();
  // The thread URL is the path plus the engine segment.
  await expect(page).toHaveURL(/\/ai\/staging\/route-1\/muse$/);

  // Reload: the same conversation reopens directly from the URL.
  await page.reload();
  await expectAppBooted(page);
  await expect(page.getByText("route-1 への返信です")).toBeVisible();
  await expect(page.locator(".thread-title")).toHaveText("ルート確認用の会話1");
  await expect(page).toHaveURL(/\/ai\/staging\/route-1\/muse$/);

  // Browser back: returns to the new-request path and popstate
  // restores that screen (the list is only in the drawer).
  await page.goBack();
  await expectAppBooted(page);
  await expect(page).toHaveURL(/\/ai\/staging\/new\/instinct$/);
  await expect(page.locator(".composer textarea")).toBeVisible();

  // Deep link: visiting a thread URL directly opens that thread.
  await page.goto("/ai/staging/route-2");
  await expectAppBooted(page);
  await expect(page.getByText("route-2 への返信です")).toBeVisible();
  await expect(page.locator(".thread-title")).toHaveText("ルート確認用の会話2");
});

// List auto-refresh (reader-style background polling): while the
// list is on screen it re-fetches every 60s in the background, and a
// reply that lands in the meantime is flagged with an unread dot on
// the row and a "未読 N" pill, until the thread is opened. The page
// clock is faked so the 60s interval fires deterministically; all
// data is dummy data and every /exec call is mocked as above.
test("ai staging list auto-refresh flags unread replies until opened", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-11-25T03:00:00.000Z") });
  const state = {
    requests: [
      {
        id: "poll-1", status: "pending", round: 1,
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:00:00.000Z",
        title: "", preview: "自動更新確認用の会話",
      },
    ],
  };
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    // Seen storage initialized (empty): a new reply counts as unread.
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") return json({ ok: true, requests: state.requests });
    if (action === "result") {
      const r = state.requests.find((x) => x.id === url.searchParams.get("id"));
      if (!r) return json({ ok: false, error: "request not found" });
      return json({
        ok: true, id: r.id, status: r.status, round: r.round, title: r.title,
        created_at: r.created_at, last_activity_at: r.last_activity_at,
        messages: [
          { round: 1, direction: "out", text: "自動更新の確認用リクエストです", at: "2026-11-25T01:00:00.000Z" },
          { round: 1, direction: "in", text: "自動更新で届いた返信です", at: "2026-11-25T01:05:00.000Z" },
        ],
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  // The default screen is the translate panel; the 依頼 tab leads to the list.
  await openRequests(page);
  await expect(page.locator(".req-title", { hasText: "自動更新確認用の会話" })).toBeVisible();
  await expect(page.locator(".unread-dot")).toHaveCount(0);
  await expect(page.locator(".unread-pill")).toHaveCount(0);

  // The reply lands on the server; one polling interval later the
  // list has picked it up on its own and flags it unread.
  state.requests = [
    { ...state.requests[0], status: "replied", last_activity_at: "2026-11-25T01:05:00.000Z" },
  ];
  await page.clock.runFor(61_000);
  await expect(page.locator(".unread-dot")).toBeVisible();
  await expect(page.locator(".unread-pill")).toContainText("未読 1");

  // Opening the thread reads the reply; back on the list the flag
  // is gone.
  await page.locator(".request-item").first().locator(".request-row").click();
  await expect(page.getByText("自動更新で届いた返信です")).toBeVisible();
  await page.goBack();
  await expectAppBooted(page);
  await expect(page.locator(".req-title", { hasText: "自動更新確認用の会話" })).toBeVisible();
  await expect(page.locator(".unread-dot")).toHaveCount(0);
  await expect(page.locator(".unread-pill")).toHaveCount(0);
});

// Thread view: the header refresh button also appears while a
// conversation is open and re-fetches that conversation in the
// background (same gated-response technique as above, no blocking
// loading UI). Reply attachments (attachments: [{name, url}] on
// result messages) render as thumbnails under the message text,
// each linked to the original url. The dummy image url is
// intercepted and served a 1x1 PNG so the thumbnail really loads.
// All data below is dummy data.
test("ai staging thread header refresh and reply attachments", async ({ page }) => {
  const IMG_URL = "https://example.com/e2e-dummy.png";
  const PNG_1PX = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const baseMessages = [
    { round: 1, direction: "out", text: "添付確認の依頼です", at: "2026-11-25T01:00:00.000Z" },
    { round: 1, direction: "in", text: "返信です", at: "2026-11-25T01:05:00.000Z" },
  ];
  let resultCalls = 0;
  let releaseSecond;
  const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
  const gateTimer = setTimeout(() => releaseSecond(), 20000);

  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      // This fixture conversation is already seen: the test counts the
      // open/refresh result() calls, and an unread reply would trigger
      // the unread-reply prefetch and add one more.
      localStorage.setItem(
        "ai:seen:v1:staging",
        JSON.stringify({ "attach-1": { repliedRound: 1 } }),
      );
    }
  });
  await page.route("https://example.com/**", async (route) => {
    await route.fulfill({ status: 200, contentType: "image/png", body: PNG_1PX });
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: [
          {
            id: "attach-1", status: "replied", round: 1,
            created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
            title: "", preview: "添付確認の依頼です",
          },
        ],
      });
    }
    if (action === "result") {
      resultCalls += 1;
      if (resultCalls > 1) await secondGate;
      const messages = resultCalls > 1
        ? [
            baseMessages[0],
            {
              ...baseMessages[1],
              attachments: [{ name: "e2e-dummy.png", url: IMG_URL }],
            },
          ]
        : baseMessages;
      return json({
        ok: true, id: "attach-1", status: "replied", round: 1, title: "",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        messages,
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  // The header refresh button belongs to the one-column layout (phone width);
  // desktop moves it into the sidebar.
  await page.setViewportSize({ width: 390, height: 844 });
  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  // The default screen is the translate panel; the 依頼 tab leads to the list.
  await openRequests(page);
  await page
    .locator(".request-item", { hasText: "添付確認の依頼です" })
    .locator(".request-row")
    .click();
  await expect(page.getByText("返信です")).toBeVisible();
  expect(resultCalls).toBe(1);
  // No attachments in the first payload: no thumbnails yet.
  await expect(page.locator(".attachment-img")).toHaveCount(0);

  // The header refresh button is available in the thread view too.
  const refresh = page.locator(".site-nav .session-note .nav-refresh");
  await expect(refresh).toBeVisible();
  await expect(refresh).toContainText("更新");

  // Clicking re-fetches the open conversation in the background:
  // busy label + disabled while in flight, thread stays on screen.
  const restingBounds = await refresh.boundingBox();
  const icon = refresh.locator(".manual-refresh-icon");
  await expect(icon).toHaveText("⟳");
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveAccessibleName("更新中…");
  await expect(icon).toHaveText("…");
  await expect(icon).toHaveCSS("animation-name", "none");
  expect(await refresh.boundingBox()).toEqual(restingBounds);
  await expect(page.locator(".thread-loading")).toHaveCount(0);
  await expect(page.getByText("返信です")).toBeVisible();
  releaseSecond();
  clearTimeout(gateTimer);

  await expect(refresh).toBeEnabled();
  await expect(icon).toHaveText("✓");
  expect(await refresh.boundingBox()).toEqual(restingBounds);
  expect(resultCalls).toBe(2);

  // The refreshed payload carries the attachment: a thumbnail
  // under the reply text, wrapped in a link to the original url.
  const img = page.locator(".bubble.in .attachment-img");
  await expect(img).toHaveCount(1);
  await expect(img).toBeVisible();
  await expect(img).toHaveAttribute("src", IMG_URL);
  const link = page.locator(".bubble.in .attachment-link");
  await expect(link).toHaveAttribute("href", IMG_URL);
  // The outgoing bubble has no attachments.
  await expect(page.locator(".bubble.out .attachment-img")).toHaveCount(0);
});

// Header layout follows reader: the manual refresh button sits in
// the global header's session-note area (class "ghost nav-refresh",
// label switches to "更新中…" while running), the unread pill sits
// in the same header area before it, and neither lives inside the
// tab group or the list body. The refresh runs the same background update
// as the polling, so the list stays on screen while it is in flight
// (the second list response is gated to observe that state).
test("ai staging header refresh matches reader layout and background behavior", async ({ page }) => {
  const state = {
    requests: [
      {
        id: "refresh-1", status: "pending", round: 1,
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:00:00.000Z",
        title: "", preview: "手動更新確認用の会話",
      },
    ],
  };
  let listCalls = 0;
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  const gateTimer = setTimeout(() => releaseRefresh(), 20000);

  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      // The translate panel's history fetch (kind=translate) is a
      // separate sequence from the main list counted below.
      if (url.searchParams.get("kind")) return json({ ok: true, requests: [] });
      listCalls += 1;
      // Calls 1-2 are the mount fetch and the tab navigation to
      // the list; the gate holds the manual refresh (call 3).
      if (listCalls > 2) await refreshGate;
      return json({ ok: true, requests: state.requests });
    }
    return json({ ok: false, error: "unknown action" });
  });

  // The header refresh button belongs to the one-column layout (phone width);
  // desktop moves it into the sidebar.
  await page.setViewportSize({ width: 390, height: 844 });
  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  // The default screen is the translate panel; the 依頼 tab leads to the list.
  await openRequests(page);
  await expect(page.locator(".req-title", { hasText: "手動更新確認用の会話" })).toBeVisible();
  // The header refresh belongs to an open conversation: open one.
  await page.locator(".request-item").first().locator(".request-row").click();
  await expect(page.locator(".thread-head")).toBeVisible();

  // Position: inside the header's session-note, not the list row.
  const refresh = page.locator(".site-nav .session-note .nav-refresh");
  await expect(refresh).toBeVisible();
  await expect(refresh).toContainText("更新");
  await expect(page.locator(".nav-tabs .nav-refresh")).toHaveCount(0);
  // The tab group holds only the two tabs (no refresh button).
  await expect(page.locator(".site-nav .nav-tabs button")).toHaveCount(2);

  // The reply lands; a manual refresh picks it up in the background.
  state.requests = [
    { ...state.requests[0], status: "replied", last_activity_at: "2026-11-25T01:05:00.000Z" },
  ];
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toContainText("更新中…");
  // The conversation stays on screen (no blocking loading row).
  await expect(page.locator(".thread-head")).toBeVisible();
  releaseRefresh();
  clearTimeout(gateTimer);

  await expect(refresh).toBeEnabled();
  await expect(refresh).toContainText("更新");
  // The unread count moves to the ☰ badge; the flag is in the drawer.
  await expect(page.locator(".nav-menu .menu-badge")).toHaveText("1");
  await page.locator(".nav-menu").click();
  await expect(page.locator(".drawer .unread-dot")).toBeVisible();
  await expect(page.locator(".nav-tabs .unread-pill")).toHaveCount(0);
  expect(listCalls).toBe(3);
});

// Translate panel (DeepL-style): a dedicated screen with a source
// pane and an output pane, a source select defaulting to
// auto-detect, a target select and a swap button. Running a
// translation goes through the normal ask flow with a translation
// instruction wrapped around the text, and the reply lands in the
// output pane (not the chat bubbles). Same mocked-session setup as
// above; the ask bodies are captured to assert what went out. All
// data is dummy data.
test("ai staging translate panel: panes, swap and output", async ({ page }) => {
  const sent = [];
  const state = { messages: [] };
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    let body = null;
    if (req.method() === "POST") {
      try {
        body = JSON.parse(req.postData() || "{}");
        action = body.action;
      } catch {
        // keep the GET-derived action (null for POSTs)
      }
    }
    sent.push({ method: req.method(), action, body });
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") return json({ ok: true, requests: [] });
    if (action === "ask") {
      state.messages = [
        { round: 1, direction: "out", text: body.prompt, at: "2026-11-25T01:00:00.000Z" },
        { round: 1, direction: "in", text: "这是翻译结果。", at: "2026-11-25T01:05:00.000Z" },
      ];
      return json({ ok: true, id: "tr-1", status: "replied", engine: "Muse" });
    }
    if (action === "result") {
      return json({
        ok: true, id: "tr-1", status: "replied", round: 1, title: "",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        messages: state.messages,
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);

  // The panel is the default screen (no list-view button involved),
  // and it has no back-to-list button: the header logo is the way back.
  await expect(page.getByRole("button", { name: "← 一覧に戻る" })).toHaveCount(0);

  // Panel layout: source select defaults to auto-detect, target
  // select lists the three languages, both panes are present.
  const source = page.locator(".translate-source-select");
  const target = page.locator(".translate-target-select");
  await expect(source).toBeVisible();
  await expect(source).toHaveValue("auto");
  await expect(source.locator("option")).toHaveText(["言語を検出する", "日本語", "英語", "中国語"]);
  await expect(target.locator("option")).toHaveText(["日本語", "英語", "中国語"]);
  await expect(page.locator(".translate-input")).toBeVisible();
  await expect(page.locator(".translate-output")).toBeVisible();
  // The panel's engine defaults to Groq (the chat side defaults to
  // Muse); the toggle in the panel can switch it.
  const groqOption = page.locator(".engine-option", { hasText: "Groq" });
  await expect(groqOption).toHaveClass(/active/);
  await expect(groqOption).toHaveAttribute("aria-pressed", "true");

  // Typing Japanese text shows the detected language, and swap
  // fixes it as the target while the chosen target becomes source.
  const original = "翻訳パネルの確認用テキストです。";
  await target.selectOption("zh");
  await page.locator(".translate-input").fill(original);
  await expect(page.locator(".translate-detected")).toContainText("検出：日本語");
  await page.locator(".swap-btn").click();
  await expect(source).toHaveValue("zh");
  await expect(target).toHaveValue("ja");
  await page.locator(".swap-btn").click();
  await expect(source).toHaveValue("ja");
  await expect(target).toHaveValue("zh");

  // Run: the ask carries the fixed-source instruction around the
  // original text, and the reply lands in the output pane.
  await page.getByRole("button", { name: "翻訳する" }).click();
  await expect(page.locator(".translate-output")).toContainText("这是翻译结果。");
  const ask = sent.find((s) => s.action === "ask");
  expect(ask).toBeTruthy();
  expect(ask.body.engine).toBe("groq");
  expect(ask.body.prompt).toContain("次の日本語の文章を中国語に翻訳してください");
  expect(ask.body.prompt).toContain("訳文のみを返してください");
  expect(ask.body.prompt.endsWith(`\n\n${original}`)).toBe(true);
  // Nothing was rendered as chat bubbles on this screen.
  await expect(page.locator(".bubble")).toHaveCount(0);

  // Back to the list via the 一覧 tab (the mock list is empty).
  await openRequests(page);
  await expect(page.getByText("まだ会話がありません")).toBeVisible();
  await expect(page.locator(".new-request")).toBeVisible();
});

// Replies are rendered as Markdown (marked + DOMPurify): structure in
// the reply becomes real elements, links open in a new tab, and raw
// HTML / inline images in the reply never reach the DOM. Sent text is
// not rendered: markdown source the user typed stays literal.
test("ai staging mocked session: replies render as markdown, sent text stays plain", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: [
          {
            id: "md-1", status: "replied", round: 1,
            created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
            title: "", preview: "Markdown確認の依頼です",
          },
        ],
      });
    }
    if (action === "result") {
      return json({
        ok: true, id: "md-1", status: "replied", round: 1, title: "",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        messages: [
          { round: 1, direction: "out", text: "送信側の **太字** です", at: "2026-11-25T01:00:00.000Z" },
          {
            round: 1, direction: "in",
            text: "## 回答です\n\nこれは **太字** です\n\n- 項目1\n- 項目2\n\n[例](https://example.com) <script>alert(1)</script> ![代替](https://example.com/x.png)",
            at: "2026-11-25T01:05:00.000Z",
          },
        ],
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  // The default screen is the translate panel; the 依頼 tab leads to the list.
  await openRequests(page);
  await page
    .locator(".request-item", { hasText: "Markdown確認の依頼です" })
    .locator(".request-row")
    .click();

  const body = page.locator(".bubble.in .md-body");
  await expect(body.locator("h2")).toHaveText("回答です");
  await expect(body.locator("strong")).toHaveText("太字");
  await expect(body.locator("li")).toHaveCount(2);
  const link = body.getByRole("link", { name: "例" });
  await expect(link).toHaveAttribute("href", "https://example.com");
  await expect(link).toHaveAttribute("target", "_blank");
  // Sanitized: no script element, no inline image from the reply body.
  await expect(body.locator("script")).toHaveCount(0);
  await expect(body.locator("img")).toHaveCount(0);

  // The sent bubble keeps the markdown source as literal plain text.
  const out = page.locator(".bubble.out");
  await expect(out.locator(".md-body")).toHaveCount(0);
  await expect(out.locator("strong")).toHaveCount(0);
  await expect(out).toContainText("**太字**");
});

// New-version banner (reader's versionCheck, ported): on load the app
// fetches its own root HTML with fetch() and compares the entry bundle
// name with the one currently running. Intercepting only the fetch
// (resourceType "fetch", not the document navigation) and answering
// with HTML that names a different bundle simulates a newer deployment
// without touching the real staging build.
test("ai staging new version banner appears when deployed bundle differs", async ({ page }) => {
  const fakeHtml =
    "<!DOCTYPE html><html><head>" +
    '<script type="module" crossorigin src="/ai/staging/assets/index-NewVersion9.js"></script>' +
    "</head><body></body></html>";
  await page.route(/\/ai\/staging\/?$/, async (route) => {
    if (route.request().resourceType() === "fetch") {
      await route.fulfill({ status: 200, contentType: "text/html", body: fakeHtml });
    } else {
      await route.continue();
    }
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  const bar = page.locator(".update-bar");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("新しい版があります");
  await expect(bar.getByRole("button", { name: "更新" })).toBeVisible();
});

// Groq model select: shown only while the engine is Groq, in both
// the chat composer area and the translate panel. The chosen model
// rides along in the ask body, and the choice is remembered on the
// device (shared between the two screens). Same mocked-session
// setup as above; all data is dummy data.
test("ai staging groq model select in chat and translate panel", async ({ page }) => {
  const sent = [];
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    let body = null;
    if (req.method() === "POST") {
      try {
        body = JSON.parse(req.postData() || "{}");
        action = body.action;
      } catch {
        // keep the GET-derived action (null for POSTs)
      }
    }
    sent.push({ method: req.method(), action, body });
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") return json({ ok: true, requests: [] });
    if (action === "ask") {
      return json({ ok: true, id: "gm-1", status: "replied", engine: body.engine || "Muse" });
    }
    if (action === "result") {
      return json({
        ok: true, id: "gm-1", status: "replied", round: 1, title: "", engine: "groq",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        messages: [
          { round: 1, direction: "out", text: "送信文", at: "2026-11-25T01:00:00.000Z" },
          { round: 1, direction: "in", text: "返信文", at: "2026-11-25T01:05:00.000Z" },
        ],
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  await openRequests(page);
  await page.locator(".new-request").click();

  // Muse (default engine): no model select anywhere.
  await expect(page.locator("#chat-model-select")).toHaveCount(0);
  await page.locator(".engine-option", { hasText: "Groq" }).click();
  const chatSelect = page.locator("#chat-model-select");
  await expect(chatSelect).toBeVisible();
  await expect(chatSelect).toHaveValue("openai/gpt-oss-120b");
  await chatSelect.selectOption("openai/gpt-oss-20b");

  await page.locator(".composer textarea").fill("モデル選択の確認です");
  await page.locator(".composer .primary-btn").click();
  await expect(page.locator(".bubble.in")).toContainText("返信文");
  const chatAsk = sent.find((s) => s.action === "ask");
  expect(chatAsk.body.engine).toBe("groq");
  expect(chatAsk.body.model).toBe("openai/gpt-oss-20b");

  // The translate panel shares the remembered choice.
  await page.goto("/ai/staging/");
  await page.getByRole("tab", { name: "翻訳" }).click();
  const translateSelect = page.locator("#translate-model-select");
  await expect(translateSelect).toBeVisible();
  await expect(translateSelect).toHaveValue("openai/gpt-oss-20b");
  await page.locator(".translate-input").fill("翻訳でもモデルを引き継ぎます");
  await page.getByRole("button", { name: "翻訳する" }).click();
  await expect(page.locator(".translate-output")).toContainText("返信文");
  const translateAsk = sent.filter((s) => s.action === "ask").at(-1);
  expect(translateAsk.body.engine).toBe("groq");
  expect(translateAsk.body.model).toBe("openai/gpt-oss-20b");
});

// Header tabs: the three tabs 翻訳 / 一覧 / 会話 live inside the
// header (after the refresh button, before ログアウト) and switch
// the screen; the active tab follows the screen (an open
// conversation activates 会話), the header logo returns to the
// 翻訳 tab, and the view + selections are carried by the URL
// path (/translate/<from>-<to>/…, /list, /new/…, /<id>/…).
// Checked at phone width, where the header must not overflow
// horizontally. Same mocked-session setup as above; all data is
// dummy data.
test("ai staging header tabs switch screens, drive the URL and fit at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: [
          {
            id: "tab-1", status: "replied", round: 1,
            created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
            title: "", preview: "タブ確認用の会話",
          },
        ],
      });
    }
    if (action === "result") {
      return json({
        ok: true, id: "tab-1", status: "replied", round: 1, title: "",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        messages: [
          { round: 1, direction: "out", text: "タブ確認の依頼です", at: "2026-11-25T01:00:00.000Z" },
          { round: 1, direction: "in", text: "タブ確認の返信です", at: "2026-11-25T01:05:00.000Z" },
        ],
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);

  const tabTranslate = page.getByRole("tab", { name: "翻訳" });
  const tabList = page.getByRole("tab", { name: "依頼" });

  // The tabs live inside the header, and the old tab bar is gone.
  await expect(page.locator(".site-nav .nav-tabs button")).toHaveCount(2);
  await expect(page.locator(".view-tabs")).toHaveCount(0);

  // Default screen: 翻訳 tab active, panel shown, and the state is
  // reflected into the URL. The header fits the phone width (no
  // horizontal overflow).
  await expect(tabTranslate).toHaveClass(/active/);
  await expect(tabTranslate).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".translate-input")).toBeVisible();
  await expect(page).toHaveURL(/\/ai\/staging\/translate\/auto-en\/groq\/120b$/);
  const overflow = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
  const barBox = await page.locator(".site-nav .nav-tabs").boundingBox();
  expect(barBox).not.toBeNull();
  expect(barBox.x + barBox.width).toBeLessThanOrEqual(390);

  // 依頼 tab: lands on 新しい依頼 (there is no list page any more).
  // The list is the sidebar (PC) or the ☰ drawer (phone).
  const narrow = (page.viewportSize()?.width ?? 0) < 900;
  await tabList.click();
  await expect(tabList).toHaveClass(/active/);
  await expect(page).toHaveURL(/\/ai\/staging\/new\/instinct$/);
  await expect(page.locator(".composer textarea")).toBeVisible();
  if (narrow) await page.locator(".nav-menu").click();
  await expect(page.locator(".req-title", { hasText: "タブ確認用の会話" })).toBeVisible();

  // 新しい依頼 button in the list: the composer, 依頼 tab stays active, URL follows.
  await page.locator(".new-request").click();
  await expect(page.locator(".thread-title")).toHaveText("新しい依頼");
  await expect(page.locator(".composer textarea")).toBeVisible();
  await expect(tabList).toHaveClass(/active/);
  await expect(page).toHaveURL(/\/ai\/staging\/new\/instinct$/);

  // Image attachments: the 📎 button shows for Muse/Instinct and
  // hides for Groq (which cannot handle images).
  await expect(page.locator(".composer .attach-btn")).toBeVisible();
  await page.locator(".engine-option", { hasText: "Groq" }).click();
  await expect(page.locator(".composer .attach-btn")).toHaveCount(0);
  await page.locator(".engine-option", { hasText: "Instinct" }).click();
  await expect(page.locator(".composer .attach-btn")).toBeVisible();
  await expect(page).toHaveURL(/\/ai\/staging\/new\/instinct$/);
  // Engine order: Instinct / Muse (Slack) / Groq; no mail engine.
  await expect(page.locator(".engine-option")).toHaveText([
    /Instinct/, /Muse/, /Groq/,
  ]);
  // Muse over Slack: its own option, URL segment and attachments.
  await page.getByRole("button", { name: "Muse Slack経由・作業向き" }).click();
  await expect(page.locator(".composer .attach-btn")).toBeVisible();
  await expect(page).toHaveURL(/\/ai\/staging\/new\/muse-slack$/);
  await page.locator(".engine-option", { hasText: "Instinct" }).click();
  await expect(page).toHaveURL(/\/ai\/staging\/new\/instinct$/);
  if ((page.viewportSize()?.width ?? 0) >= 900) {
    // Desktop: two panes. The list stays in the sidebar next to the
    // new-request screen, so there is no 「‹ 一覧」 button.
    await expect(page.locator(".req-sidebar")).toBeVisible();
    await expect(page.getByRole("button", { name: "‹ 一覧" })).toHaveCount(0);
    // The sidebar shrinks to an icon rail and expands again.
    await page.getByRole("button", { name: "一覧を閉じる" }).click();
    await expect(page.locator(".side-rail")).toBeVisible();
    await page.getByRole("button", { name: "一覧を開く" }).click();
    await expect(page.locator(".req-sidebar .request-item").first()).toBeVisible();
  } else {
    // Phone: no 「‹ 一覧」 button; the ☰ button opens the drawer.
    await expect(page.getByRole("button", { name: "‹ 一覧" })).toHaveCount(0);
    await expect(page.locator(".nav-menu")).toBeVisible();
    await expect(page.locator(".drawer")).toHaveCount(0);
  }

  // Opening a conversation from the list keeps 依頼 active, and the
  // conversation gets its own URL (path carries the id).
  if (narrow) await page.locator(".nav-menu").click();
  await page.locator(".request-item").first().locator(".request-row").click();
  await expect(page.getByText("タブ確認の返信です")).toBeVisible();
  await expect(tabList).toHaveClass(/active/);
  await expect(tabTranslate).not.toHaveClass(/active/);
  await expect(page).toHaveURL(/\/ai\/staging\/tab-1/);

  // Browser back returns to the new-request screen (popstate restores the view).
  await page.goBack();
  await expectAppBooted(page);
  await expect(page.locator(".composer textarea")).toBeVisible();
  await expect(tabList).toHaveClass(/active/);
  await expect(page).toHaveURL(/\/ai\/staging\/new\/instinct$/);

  // The header logo returns to the top = the 翻訳 tab.
  await page.locator(".brand").click();
  await expect(page.locator(".translate-input")).toBeVisible();
  await expect(tabTranslate).toHaveClass(/active/);

  // Header wording follows reader: the quiet button is ログアウト.
  await expect(page.locator(".site-nav .nav-logout")).toHaveText("ログアウト");

  // Deep link with a multi-segment path: arrives through the
  // spa-github-pages 404 restore and opens the translate screen
  // with the selections named by the path. The legacy /claude
  // engine segment is read as Muse and the URL is rewritten
  // to the current /muse spelling.
  await page.goto("/ai/staging/translate/ja-zh/claude");
  await expectAppBooted(page);
  await expect(page.locator(".translate-input")).toBeVisible();
  await expect(page.locator(".translate-source-select")).toHaveValue("ja");
  await expect(page.locator(".translate-target-select")).toHaveValue("zh");
  await expect(page.getByRole("button", { name: "Muse Slack経由・非同期" })).toHaveClass(/active/);
  await expect(page).toHaveURL(/\/ai\/staging\/translate\/ja-zh\/muse-slack$/);
});

// Translate history: translations live under the translate screen,
// not in the chat list. The mocked backend answers list by kind:
// no kind -> chat conversations only, kind=translate -> translations.
// Clicking a history row loads the pair back into the panes.
test("ai staging translate history: listed under the panel, excluded from the chat list, row restores the panes", async ({ page }) => {
  const prompt = "【翻訳依頼】次の日本語の文章を英語に翻訳してください。訳文のみを返してください。\n\nおはようございます。";
  const chatReq = {
    id: "hist-chat-1", status: "replied", round: 1,
    created_at: "2026-11-25T02:00:00.000Z", last_activity_at: "2026-11-25T02:05:00.000Z",
    title: "", preview: "履歴とは別の普通の会話",
  };
  const translateReq = {
    id: "hist-tr-1", status: "replied", round: 1,
    created_at: "2026-11-25T12:00:00.000Z", last_activity_at: "2026-11-25T12:05:00.000Z",
    title: "", preview: prompt,
  };
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({ ok: true, requests: url.searchParams.get("kind") === "translate" ? [translateReq] : [chatReq] });
    }
    if (action === "result") {
      const id = url.searchParams.get("id");
      if (id === "hist-tr-1") {
        return json({
          ok: true, id, status: "replied", round: 1, title: "",
          messages: [
            { round: 1, direction: "out", text: prompt, at: "2026-11-25T12:00:00.000Z" },
            { round: 1, direction: "in", text: "Good morning.", at: "2026-11-25T12:05:00.000Z" },
          ],
        });
      }
      return json({
        ok: true, id, status: "replied", round: 1, title: "",
        messages: [
          { round: 1, direction: "out", text: "履歴とは別の普通の会話", at: "2026-11-25T02:00:00.000Z" },
          { round: 1, direction: "in", text: "普通の返信です", at: "2026-11-25T02:05:00.000Z" },
        ],
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);

  // The history section sits under the translate panel and shows the
  // original, the translation and the language pair.
  const row = page.locator(".translate-history-row");
  await expect(row).toHaveCount(1);
  await expect(row.locator(".th-original")).toContainText("おはようございます。");
  await expect(row.locator(".th-translated")).toContainText("Good morning.");
  await expect(row.locator(".th-meta")).toContainText("日本語→英語");

  // Clicking the row restores both panes and the language pair,
  // staying on the translate screen.
  await row.click();
  await expect(page.locator(".translate-input")).toHaveValue("おはようございます。");
  await expect(page.locator(".translate-output")).toContainText("Good morning.");
  await expect(page.locator(".translate-source-select")).toHaveValue("ja");
  await expect(page.locator(".translate-target-select")).toHaveValue("en");
  await expect(page.locator(".bubble")).toHaveCount(0);

  // The chat list holds only the ordinary conversation: the
  // translation does not appear there.
  await openRequests(page);
  await expect(page.locator(".request-item")).toHaveCount(1);
  await expect(page.locator(".req-title")).toContainText("履歴とは別の普通の会話");
  await expect(page.locator(".request-list")).not.toContainText("おはようございます");
});

// Translate history deletion: each history row carries the same
// two-step inline confirmation as the chat list. Cancel sends
// nothing; confirming sends the delete for that conversation and
// the row disappears (and stays gone after a refetch).
test("ai staging translate history: inline delete confirmation removes the entry", async ({ page }) => {
  const prompt = "【翻訳依頼】次の日本語の文章を英語に翻訳してください。訳文のみを返してください。\n\n削除する翻訳です。";
  const state = {
    requests: [
      {
        id: "hist-del-1", status: "replied", round: 1,
        created_at: "2026-11-25T12:00:00.000Z", last_activity_at: "2026-11-25T12:05:00.000Z",
        title: "", preview: prompt,
      },
    ],
  };
  const sent = [];
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    let body = null;
    if (req.method() === "POST") {
      try {
        body = JSON.parse(req.postData() || "{}");
        action = body.action;
      } catch {
        // keep the GET-derived action
      }
    }
    sent.push({ method: req.method(), action, body });
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: url.searchParams.get("kind") === "translate" ? state.requests : [],
      });
    }
    if (action === "result") {
      const id = url.searchParams.get("id");
      return json({
        ok: true, id, status: "replied", round: 1, title: "",
        messages: [
          { round: 1, direction: "out", text: prompt, at: "2026-11-25T12:00:00.000Z" },
          { round: 1, direction: "in", text: "A translation to delete.", at: "2026-11-25T12:05:00.000Z" },
        ],
      });
    }
    if (action === "delete") {
      state.requests = state.requests.filter((x) => x.id !== body.id);
      return json({ ok: true, id: body.id });
    }
    return json({ ok: false, error: "unknown action" });
  });

  page.on("dialog", (dialog) => dialog.accept());

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);

  const item = page.locator(".translate-history-item");
  await expect(item).toHaveCount(1);
  await expect(item.locator(".th-original")).toContainText("削除する翻訳です。");

  // Cancel: the confirmation expands inline, and cancelling it
  // sends no delete and keeps the row.
  await item.getByRole("button", { name: "削除", exact: true }).click();
  await expect(item.locator(".delete-confirm")).toContainText("この会話を削除しますか");
  await item.locator(".delete-confirm").getByRole("button", { name: "キャンセル" }).click();
  await expect(item.locator(".delete-confirm")).toHaveCount(0);
  await expect(item.locator(".translate-history-row")).toHaveCount(1);
  expect(sent.some((s) => s.action === "delete")).toBeFalsy();

  // Confirm: the delete goes out for the history entry and the
  // empty note replaces the row.
  await item.getByRole("button", { name: "削除", exact: true }).click();
  await item
    .locator(".delete-confirm")
    .getByRole("button", { name: "本当に削除" })
    .click();
  await expect(page.locator(".translate-history-item")).toHaveCount(0);
  await expect(page.locator(".translate-history")).toContainText("まだ翻訳履歴がありません");
  expect(sent.some((s) => s.action === "delete" && s.body && s.body.id === "hist-del-1")).toBeTruthy();
});

// Delete-all: both the chat list and the translate history carry a
// 全削除 button with the same two-step inline confirmation. Each
// one deletes only its own kind, via one server-side delete_all
// request (the list is capped at 20 rows per kind, so per-id
// deletes could never reach older rows).
test("ai staging delete-all: clears each kind from its own screen only", async ({ page }) => {
  const prompt = "【翻訳依頼】次の日本語の文章を英語に翻訳してください。訳文のみを返してください。\n\n全削除する翻訳です。";
  const state = {
    chats: [
      {
        id: "chat-all-1", status: "replied", round: 1,
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        title: "", preview: "全削除する会話の一件目",
      },
      {
        id: "chat-all-2", status: "replied", round: 1,
        created_at: "2026-11-25T02:00:00.000Z", last_activity_at: "2026-11-25T02:05:00.000Z",
        title: "", preview: "全削除する会話の二件目",
      },
    ],
    translates: [
      {
        id: "hist-all-1", status: "replied", round: 1,
        created_at: "2026-11-25T12:00:00.000Z", last_activity_at: "2026-11-25T12:05:00.000Z",
        title: "", preview: prompt,
      },
    ],
  };
  const sent = [];
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
    if (localStorage.getItem("ai:seen:v1:staging") === null) {
      localStorage.setItem("ai:seen:v1:staging", "{}");
    }
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    let body = null;
    if (req.method() === "POST") {
      try {
        body = JSON.parse(req.postData() || "{}");
        action = body.action;
      } catch {
        // keep the GET-derived action
      }
    }
    sent.push({ method: req.method(), action, body });
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: url.searchParams.get("kind") === "translate" ? state.translates : state.chats,
      });
    }
    if (action === "result") {
      const id = url.searchParams.get("id");
      return json({
        ok: true, id, status: "replied", round: 1, title: "",
        messages: [
          { round: 1, direction: "out", text: prompt, at: "2026-11-25T12:00:00.000Z" },
          { round: 1, direction: "in", text: "A translation to delete all.", at: "2026-11-25T12:05:00.000Z" },
        ],
      });
    }
    if (action === "delete") {
      state.chats = state.chats.filter((x) => x.id !== body.id);
      state.translates = state.translates.filter((x) => x.id !== body.id);
      return json({ ok: true, id: body.id });
    }
    if (action === "delete_all") {
      const key = body.kind === "translate" ? "translates" : "chats";
      const deleted = state[key].length;
      state[key] = [];
      return json({ ok: true, kind: body.kind, deleted });
    }
    return json({ ok: false, error: "unknown action" });
  });

  page.on("dialog", (dialog) => dialog.accept());

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);

  // Translate history first (default screen): cancel sends nothing,
  // confirming deletes only the translate entry.
  const history = page.locator(".translate-history");
  await expect(page.locator(".translate-history-item")).toHaveCount(1);
  await history.getByRole("button", { name: "全削除", exact: true }).click();
  await expect(history.locator(".delete-confirm")).toContainText("翻訳履歴をすべて（1件）削除しますか");
  await history.locator(".delete-confirm").getByRole("button", { name: "キャンセル" }).click();
  await expect(history.locator(".delete-confirm")).toHaveCount(0);
  expect(sent.some((s) => s.action === "delete" || s.action === "delete_all")).toBeFalsy();

  await history.getByRole("button", { name: "全削除", exact: true }).click();
  await history
    .locator(".delete-confirm")
    .getByRole("button", { name: "すべて削除" })
    .click();
  await expect(page.locator(".translate-history-item")).toHaveCount(0);
  await expect(history).toContainText("まだ翻訳履歴がありません");
  // One server-side delete_all for the translate kind, no per-id deletes.
  expect(sent.filter((s) => s.action === "delete_all")).toHaveLength(1);
  expect(sent.some((s) => s.action === "delete_all" && s.body && s.body.kind === "translate")).toBeTruthy();
  expect(sent.some((s) => s.action === "delete")).toBeFalsy();

  // The chat list is untouched by the translate delete-all.
  await openRequests(page);
  await expect(page.locator(".request-item")).toHaveCount(2);

  // Chat delete-all: one delete_all for the chat kind, then the empty state.
  // Desktop (two-pane) keeps 全削除 inside the sidebar's ⋯ menu.
  if (await page.locator(".list-menu summary").count()) await page.locator(".list-menu summary").click();
  await page.locator(".list-actions").getByRole("button", { name: "全削除", exact: true }).click();
  await expect(page.locator(".list-actions .delete-confirm")).toContainText("すべての会話（2件）を削除しますか");
  await page
    .locator(".list-actions .delete-confirm")
    .getByRole("button", { name: "すべて削除" })
    .click();
  await expect(page.locator(".request-item")).toHaveCount(0);
  await expect(page.getByText("まだ会話がありません")).toBeVisible();
  // The server-side delete_all goes out after the screen is already
  // empty: wait for it to arrive.
  await expect
    .poll(() => sent.filter((s) => s.action === "delete_all").map((s) => s.body.kind).sort())
    .toEqual(["chat", "translate"]);
  expect(sent.some((s) => s.action === "delete")).toBeFalsy();
});

// Temporary access link (#share=<token>, same form as the other
// apps): opening the link exchanges the token via shareLogin, saves
// the share session (no issue card, as in the other apps) and lands
// on the translate screen with the hash gone. An owner session then
// issues a fresh link from the bottom card, with inline confirmation.
// All tokens below are dummy values and every /exec call is mocked.
test("ai staging temporary access link: exchange, hash removal and issuing", async ({ page, baseURL }) => {
  const sent = [];
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    let body = null;
    if (req.method() === "POST") {
      try {
        body = JSON.parse(req.postData() || "{}");
        action = body.action;
      } catch {
        // keep the GET-derived action
      }
    }
    sent.push({ method: req.method(), action, body });
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "shareLogin") {
      return body.shareToken === "dummy-share-token"
        ? json({ ok: true, sessionToken: "e2e-dummy-session", expiresAt: "2999-01-01T00:00:00.000Z" })
        : json({ ok: false, error: "unauthorized" });
    }
    if (action === "issueShareLink") {
      return json({ ok: true, shareToken: "dummy-issued-token", expiresAt: "2999-01-01T00:00:00.000Z" });
    }
    if (action === "list") return json({ ok: true, requests: [] });
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/#share=dummy-share-token");
  expect(resp.status()).toBe(200);
  await expectAppBooted(page);
  await expect(page.locator(".translate-input")).toBeVisible();
  await expect(page).toHaveURL(/\/ai\/staging\/translate\/auto-en\/groq\/120b$/);
  expect(sent.some((s) => s.action === "shareLogin" && s.body && s.body.shareToken === "dummy-share-token")).toBeTruthy();
  const stored = await page.evaluate(() => localStorage.getItem("ai:session:v1:staging"));
  expect(JSON.parse(stored).token).toBe("e2e-dummy-session");
  expect(JSON.parse(stored).role).toBe("share");
  await expect(page.locator(".share-link-box")).toHaveCount(0);

  // Issue a fresh link as the owner: bottom card, inline
  // confirmation, then the unified #share= form with its status.
  await page.evaluate(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-owner", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
  });
  await page.goto("/ai/staging/");
  await expect(page.locator(".share-link-title")).toHaveText("一時アクセスリンク");
  await page.locator(".share-link-title").click(); // 折りたたみを開く
  await page.getByRole("button", { name: "1か月間有効なURLを発行" }).click();
  await expect(page.getByText("新しいリンクを発行すると、いまのリンクは使えなくなります。発行しますか？")).toBeVisible();
  await page.getByRole("button", { name: "発行する" }).click();
  const input = page.locator(".share-link-input");
  await expect(input).toBeVisible();
  await expect(input).toHaveValue(new URL("/ai/staging/#share=dummy-issued-token", baseURL).href);
  await expect(page.locator(".share-link-status")).toContainText("有効なリンクがあります（");
  await expect(page.locator(".share-link-note")).toContainText("この URL を表示できるのは発行直後だけです");
  expect(sent.some((s) => s.action === "issueShareLink")).toBeTruthy();
});

test("ai staging temporary access link: invalid link falls back to sign-in", async ({ page }) => {
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    let action = new URL(req.url()).searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "shareLogin") return json({ ok: false, error: "unauthorized" });
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/#share=dummy-expired-token");
  expect(resp.status()).toBe(200);
  await expectAppBooted(page);
  await expect(page.getByText("Googleログインが必要です。許可されたアカウントでサインインしてください。")).toBeVisible();
  await expect(page.getByText("この一時アクセスリンクは無効か、期限切れです。発行者に新しいリンクを依頼してください。")).toBeVisible();
  await expect(page).toHaveURL(/\/ai\/staging\/$/);
});

// Phone: the list lives in a ☰ drawer (there is no list page). It opens
// from the ☰ button, closes by the backdrop, the ✕ button and Esc, and
// picking a request moves to it and closes the drawer. /ai/list is gone.
test("ai staging phone drawer: ☰ opens the list, closes by backdrop, ✕, Esc and selection", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("ai:session:v1:staging", JSON.stringify({ token: "dummy", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }));
    localStorage.setItem("ai:seen:v1:staging", "{}");
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const url = new URL(route.request().url());
    const action = url.searchParams.get("action");
    const json = (body) => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });
    if (action === "list") {
      return json({ ok: true, requests: [{
        id: "dr-1", status: "replied", round: 1, engine: "instinct",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        title: "", preview: "ドロワー確認用の会話",
      }] });
    }
    if (action === "result") {
      return json({ ok: true, id: "dr-1", status: "replied", round: 1, title: "", engine: "instinct",
        messages: [{ round: 1, direction: "out", text: "ドロワーの依頼です", at: "2026-11-25T01:00:00.000Z" }] });
    }
    return json({ ok: false, error: "unknown action" });
  });

  await page.goto("/ai/staging/new/muse");
  await expectAppBooted(page);
  await expect(page.locator(".composer textarea")).toBeVisible();
  await expect(page.getByRole("button", { name: "‹ 一覧" })).toHaveCount(0);
  const menu = page.locator(".nav-menu");
  await expect(menu).toBeVisible();

  // Backdrop closes it.
  await menu.click();
  await expect(page.locator(".drawer .request-row")).toBeVisible();
  await page.locator(".drawer-backdrop").click({ position: { x: 370, y: 400 } });
  await expect(page.locator(".drawer")).toHaveCount(0);

  // ✕ closes it.
  await menu.click();
  await page.getByRole("button", { name: "一覧を閉じる" }).click();
  await expect(page.locator(".drawer")).toHaveCount(0);

  // Esc closes it.
  await menu.click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);

  // Picking a request opens it and closes the drawer.
  await menu.click();
  await page.locator(".drawer .request-row").click();
  await expect(page.locator(".bubble.out")).toContainText("ドロワーの依頼です");
  await expect(page.locator(".drawer")).toHaveCount(0);
  await expect(page).toHaveURL(/\/ai\/staging\/dr-1\/instinct$/);

  // The drawer never overflows the page horizontally.
  await menu.click();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(overflow).toBe(true);
});

// Regression: the 「最新へ」 button used to be position:fixed with
// bottom:132px. On iPhone the layout viewport does not shrink when the
// keyboard opens, so the button floated in the middle of the visible
// area and covered the composer while typing. It is now anchored to
// the sticky composer itself, so it must sit directly above the
// composer and never overlap it or the send button, at full height and
// with the visible area shrunk (what the keyboard does on iOS).
test("ai staging to-latest button stays above the composer at phone width", async ({ page }) => {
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
    const req = route.request();
    const url = new URL(req.url());
    const action = url.searchParams.get("action");
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") {
      return json({
        ok: true,
        requests: [
          {
            id: "tl-1", status: "replied", round: 15,
            created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
            title: "最新へボタンの会話", preview: "プレビュー",
          },
        ],
      });
    }
    if (action === "result") {
      return json({
        ok: true, id: "tl-1", status: "replied", round: 15, title: "最新へボタンの会話",
        created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
        messages: MESSAGES,
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  const resp = await page.goto("/ai/staging/");
  expect(resp.status()).toBe(200);
  await openRequests(page);
  await page.locator(".request-row").click();
  await expect(page.locator(".bubble").last()).toBeVisible();

  // Scrolling away from the bottom shows the button. 着地の安定化
  // (holdLanding) は開いてから 1.5s の間、高さ変化のたびに最新位置へ
  // スクロールし直し、実ユーザーの操作 (touchstart/wheel) でだけ止まる。
  // JS からの scrollTo では止まらず repin に負けて「最新へ」が出ない
  // ため、先に wheel を送って着地を止める。
  await page.mouse.wheel(0, -100);
  await page.evaluate(() => window.scrollTo(0, 0));
  const button = page.locator(".to-latest");
  await expect(button).toBeVisible();
  // The button is anchored to the composer itself.
  await expect(page.locator(".composer > .to-latest")).toHaveCount(1);

  const assertAboveComposer = async () => {
    const btn = await button.boundingBox();
    const composer = await page.locator(".composer").boundingBox();
    const send = await page.locator(".composer .primary-btn").boundingBox();
    expect(btn).not.toBeNull();
    expect(composer).not.toBeNull();
    // No vertical overlap with the composer (which contains the send button).
    expect(btn.y + btn.height).toBeLessThanOrEqual(composer.y);
    // It hugs the composer: within 24px above its top edge.
    expect(composer.y - (btn.y + btn.height)).toBeLessThanOrEqual(24);
    if (send) {
      const overlapX = btn.x < send.x + send.width && btn.x + btn.width > send.x;
      const overlapY = btn.y < send.y + send.height && btn.y + btn.height > send.y;
      expect(overlapX && overlapY).toBe(false);
    }
  };
  await assertAboveComposer();

  // Keyboard open on iOS shrinks the visible area; simulate with a
  // short viewport while the textarea is focused.
  await page.locator(".composer textarea").click();
  await page.setViewportSize({ width: 390, height: 320 });
  await expect(button).toBeVisible();
  await assertAboveComposer();

  // The button still jumps to the latest message and hides itself.
  await button.click();
  await expect(button).toHaveCount(0);
  const lastBox = await page.locator(".bubble").last().boundingBox();
  expect(lastBox).not.toBeNull();
  expect(lastBox.y).toBeLessThan(320);
});

// local-first: 本物のブラウザ (本物の IndexedDB) で、リロード後に
// サーバーの応答を待たずに保存済みの内容が出ること。jsdom のテストでは
// localDb をメモリのモックに差し替えているので、IndexedDB への保存と
// 読み出し (別ページ読み込みをまたぐ永続化) はここでだけ確かめられる。
// 2回目以降のロードでは一覧 (list) と会話 (result) の API を保留し、
// 表示が端末の保存分だけから出ていることを見る。全てダミーデータ。
test("ai staging local-first: reload shows stored thread and list without waiting for the server", async ({ page }) => {
  const requests = [
    {
      id: "lf-1", status: "replied", round: 1,
      created_at: "2026-11-25T01:00:00.000Z", last_activity_at: "2026-11-25T01:05:00.000Z",
      title: "保存確認用の会話", preview: "保存確認のプレビュー",
    },
  ];
  let holdServer = false;
  await page.addInitScript(() => {
    localStorage.setItem(
      "ai:session:v1:staging",
      JSON.stringify({ token: "e2e-dummy-session", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }),
    );
  });
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let action = url.searchParams.get("action");
    if (req.method() === "POST") {
      try {
        action = JSON.parse(req.postData() || "{}").action;
      } catch {
        // keep the GET-derived action
      }
    }
    // 保留中はサーバーが極端に遅い状況を再現する (応答を返さない)。
    if (holdServer && (action === "list" || action === "result")) return;
    const json = (obj) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });
    if (action === "list") return json({ ok: true, requests });
    if (action === "result") {
      const r = requests.find((x) => x.id === url.searchParams.get("id"));
      if (!r) return json({ ok: false, error: "request not found" });
      return json({
        ok: true, id: r.id, status: r.status, round: r.round, title: r.title,
        created_at: r.created_at, last_activity_at: r.last_activity_at,
        messages: [
          { round: 1, direction: "out", text: "保存確認の依頼です", at: r.created_at },
          { round: 1, direction: "in", text: "保存確認の返信です", at: r.last_activity_at },
        ],
      });
    }
    return json({ ok: false, error: "unknown action" });
  });

  // 1回目: 通常どおり開いて、会話と一覧を端末へ保存させる。
  await page.goto("/ai/staging/");
  await openRequests(page);
  await page
    .locator(".request-item", { hasText: "保存確認用の会話" })
    .locator(".request-row")
    .click();
  await expect(page.getByText("保存確認の返信です")).toBeVisible();
  // 保存は裏で非同期に走るので、IndexedDB に入るまで待つ。
  await expect
    .poll(async () => page.evaluate(() => new Promise((resolve) => {
      const open = indexedDB.open("ai:db:v1:staging");
      open.onerror = () => resolve("error");
      open.onsuccess = () => {
        const db = open.result;
        try {
          const tx = db.transaction(["threads", "meta"], "readonly");
          const t = tx.objectStore("threads").get("lf-1");
          const l = tx.objectStore("meta").get("listV1");
          tx.oncomplete = () => {
            db.close();
            resolve(`${t.result ? "thread" : "-"}:${l.result ? "list" : "-"}`);
          };
        } catch {
          db.close();
          resolve("no-store");
        }
      };
    })), { timeout: 10000 })
    .toBe("thread:list");

  // 2回目: サーバーが応答しない状態で会話URLをリロードする。
  holdServer = true;
  await page.reload();
  await expectAppBooted(page);
  // 翻訳画面を挟まず、保存済みの会話が (読み込み表示なしで) 出る。
  // 404 リダイレクト + JS 起動 + IndexedDB 復元の直列なので、
  // 冷えた CDN 経由でも足りるだけの待ちを取る。
  await expect(page.getByText("保存確認の返信です")).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".translate-head")).toHaveCount(0);
  await expect(page.locator(".thread-loading")).toHaveCount(0);
  await expect(page).toHaveURL(/\/ai\/staging\/lf-1\/muse$/);

  // 一覧もサーバーの応答を待たずに保存分から出る。
  await page.goto("/ai/staging/");
  await openRequests(page);
  await expect(page.locator(".request-item", { hasText: "保存確認用の会話" })).toBeVisible({ timeout: 5000 });
});

// Run through the real composer, network wrapper, and polling for both Slack
// recipients. Fixtures never log in, call GAS, or post to Slack.
for (const [label, engine] of [["Muse", "muse-slack"], ["Duet", "duet"]]) {
  test(`ai staging ${label}: acceptance, late final reply and retry without duplicate messages`, async ({ page, baseURL }) => {
    const at = "2026-11-25T04:00:00.000Z";
    const id = `staging-recipient-${engine}`;
    const token = "e2e-recipient-fixture";
    const prompt = `${label}への初回テスト`;
    const followup = `${label}への追加テスト`;
    const acknowledgement = "受付のテスト返信";
    const final = "遅れて届く最終テスト返信";
    const followupReply = "追加依頼へのテスト返信";
    const writes = [];
    const accepted = [];
    const messages = [];
    const reads = [];
    let round = 0;
    let status = "pending";
    let failFollowup = true;
    let releaseAsk;
    const askGate = new Promise((resolve) => { releaseAsk = resolve; });

    // No external requests other than to the preview origin can escape.
    // Page routes take precedence over this context-level guard.
    const origin = new URL(baseURL).origin;
    await page.context().route("**/*", (route) => new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort());
    await page.clock.install({ time: new Date(at) });
    await page.addInitScript((sessionToken) => {
      localStorage.setItem("ai:session:v1:staging", JSON.stringify({
        token: sessionToken, role: "owner", expiresAt: "2999-01-01T00:00:00.000Z",
      }));
    }, token);

    const summary = () => ({
      id, engine, status, round, created_at: at, last_activity_at: at,
      title: `${label} のテスト会話`, preview: prompt,
    });
    const incoming = (text, msg_id, seconds) => ({
      round, direction: "in", text, msg_id,
      at: new Date(Date.parse(at) + seconds * 1000).toISOString(),
    });
    await page.route(/^https:\/\/script\.google\.com\/macros\//, async (route) => {
      const request = route.request();
      const params = new URL(request.url()).searchParams;
      const body = request.method() === "POST" ? request.postDataJSON() : null;
      const action = body?.action ?? params.get("action");
      const json = (payload) => route.fulfill({ json: payload });
      if (action === "list") {
        return json({
          ok: true, capabilities: { duet: true },
          requests: round && params.get("kind") !== "translate" ? [summary()] : [],
        });
      }
      if (action === "result" && round && params.get("id") === id) {
        reads.push({ round, status, replies: messages.filter((m) => m.direction === "in").length });
        return json({ ok: true, ...summary(), messages });
      }
      if (action === "ask" || action === "answer") {
        writes.push(body);
        if (action === "ask") {
          await askGate;
        } else if (failFollowup) {
          // The fixture rejects *before* acceptance. This does not simulate
          // the ambiguous case where the server accepts but the ack is lost.
          failFollowup = false;
          return route.abort("failed");
        }
        accepted.push(body);
        round += 1;
        status = "pending";
        messages.push({ round, direction: "out", text: body.prompt ?? body.text, at });
        return json({ ok: true, id, engine, status, round });
      }
      return json({ ok: false, error: "unexpected fixture request" });
    });

    await page.goto("/ai/staging/new/instinct");
    await expectAppBooted(page);
    await page.getByRole("group", { name: "相手のAIを選ぶ" })
      .getByRole("button", { name: new RegExp(`^${label}`) }).click();
    await expect(page).toHaveURL(new RegExp(`/new/${engine}$`));

    const draft = page.locator(".composer textarea");
    const submit = page.locator(".composer button[type=submit]");
    const sent = page.locator(".messages .bubble.out");
    const received = page.locator(".messages .bubble.in");
    const receipt = page.locator(".thread-status");
    const expectedAsk = { action: "ask", sessionToken: token, prompt, engine };
    const expectedAnswer = {
      action: "answer", sessionToken: token, id, text: followup,
      ...(engine === "duet" ? { engine } : {}),
    };

    try {
      await draft.fill(prompt);
      await submit.click();
      await expect(sent).toHaveCount(1);
      await expect(sent.getByRole("status")).toHaveText("送信中");
      await expect.poll(() => writes).toEqual([expectedAsk]);
      expect(accepted).toHaveLength(0);
    } finally {
      releaseAsk();
    }
    await expect(page).toHaveURL(new RegExp(`/${id}/${engine}$`));
    await expect(receipt).toHaveText("送信済み");
    await expect.poll(() => reads).toContainEqual({ round: 1, status: "pending", replies: 0 });
    await expect(received).toHaveCount(0);

    messages.push(incoming(acknowledgement, "ack-1", 5));
    status = "replied";
    await page.clock.runFor(6_000);
    await expect(received.locator(".md-body")).toHaveText([acknowledgement]);
    await expect(receipt).toHaveText("返信あり");

    // After an acknowledgment marked replied, Slack polling must continue
    // and the same message ID returned again must not render a second bubble.
    const readsBeforeRepeat = reads.length;
    await page.clock.runFor(61_000); // replied polling interval (60s)
    await expect.poll(() => reads.length).toBeGreaterThan(readsBeforeRepeat);
    await expect(received.locator(".md-body")).toHaveText([acknowledgement]);
    messages.push(incoming(final, "final-1", 20));
    await page.clock.runFor(61_000); // replied polling interval (60s)
    await expect(received.locator(".md-body")).toHaveText([acknowledgement, final]);

    await draft.fill(followup);
    await submit.click();
    await expect.poll(() => writes).toEqual([expectedAsk, expectedAnswer]);
    await expect(sent).toHaveCount(2);
    await expect(sent.last()).toContainText(followup);
    expect(accepted).toEqual([expectedAsk]);
    await page.clock.runFor(2_000);
    await expect.poll(() => accepted).toEqual([expectedAsk, expectedAnswer]);
    await expect.poll(() => reads).toContainEqual({ round: 2, status: "pending", replies: 2 });
    await expect(draft).toHaveValue("");
    messages.push(incoming(followupReply, "final-2", 40));
    status = "replied";
    await page.clock.runFor(6_000);
    await expect(received.locator(".md-body")).toHaveText([acknowledgement, final, followupReply]);

    const reloaded = page.waitForResponse((response) => {
      const params = new URL(response.url()).searchParams;
      return response.ok() && params.get("action") === "result" && params.get("id") === id;
    });
    await page.reload();
    await reloaded;
    await expectAppBooted(page);
    await expect(page).toHaveURL(new RegExp(`/${id}/${engine}$`));
    await expect(sent).toHaveCount(2);
    await expect(sent).toContainText([prompt, followup]);
    await expect(received.locator(".md-body")).toHaveText([acknowledgement, final, followupReply]);
    await expect(draft).toHaveValue("");
    expect(writes).toEqual([expectedAsk, expectedAnswer, expectedAnswer]);
    expect(accepted).toEqual([expectedAsk, expectedAnswer]);
  });
}

// CI: run required checks for this PR.

for (const width of [390, 1280]) {
  test(`ai group chat lands and follows new replies without interrupting history at ${width}px`, async ({ page, baseURL }) => {
    test.skip(!baseURL?.startsWith("http://127.0.0.1:"), "synthetic local preview only");
    await page.setViewportSize({ width, height: 844 });
    const at = '2026-12-19T08:00:00.000Z';
    const group = { id: 'group-scroll', title: '長いグループ会話', updatedAt: at };
    const messages = Array.from({ length: 30 }, (_, index) => ({
      id: `msg-${index}`,
      author: index % 2 ? 'muse' : 'user',
      text: `グループの発言 ${index}`,
      createdAt: new Date(Date.parse(at) + index * 1000).toISOString(),
    }));
    const reply = (suffix) => messages.push({
      id: `new-${suffix}`, author: 'instinct', text: `新着の返信 ${suffix}`,
      createdAt: new Date(Date.parse(at) + messages.length * 1000).toISOString(),
    });
    await page.clock.install({ time: new Date(at) });
    await page.addInitScript(() => {
      localStorage.setItem('ai:session:v1:staging', JSON.stringify({
        token: 'group-scroll-fixture', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z',
      }));
    });
    await page.route(/script\.google\.com\/macros\//, (route) => {
      const request = route.request();
      const action = request.method() === 'POST'
        ? request.postDataJSON().action : new URL(request.url()).searchParams.get('action');
      const succeed = (data) => route.fulfill({ json: { ok: true, ...data } });
      if (action === 'list') return succeed({ requests: [{
        id: group.id, engine: 'group', status: 'replied', round: 1,
        title: group.title, created_at: at, last_activity_at: at,
      }], capabilities: { groupChat: true } });
      if (action === 'group_read') return succeed({ group, messages });
      return route.abort();
    });

    const scroller = page.locator('.messages');
    const latest = page.getByRole('button', { name: '最新へ' });
    const expectAtBottom = async (text) => {
      const bubble = scroller.locator('.bubble').last();
      await expect(bubble).toContainText(text);
      await expect(bubble).toBeInViewport({ ratio: 0.9 });
      await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(2);
      await expect(latest).toHaveCount(0);
    };
    // Advance in 20s steps with real waits between, so the list
    // polling (20s) can complete and re-confirm the session; a single
    // 60s jump would let the 60s session-confirmation window lapse
    // before its async refresh lands, disabling the composer.
    const advanceGroupPolling = async () => {
      for (let i = 0; i < 3; i++) {
        await page.clock.runFor(20_000);
        await page.waitForTimeout(50);
      }
    };
    await page.goto(`/ai/staging/${group.id}/group`);
    await expectAtBottom('グループの発言 29');
    reply('その1');
    await advanceGroupPolling();
    await expectAtBottom('新着の返信 その1');

    await scroller.evaluate((el) => { el.scrollTop = 0; });
    await expect(latest).toBeVisible();
    reply('その2');
    await advanceGroupPolling();
    await expect(scroller.locator('.bubble').last()).toContainText('新着の返信 その2');
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(latest).toBeVisible();
    await latest.click();
    await expectAtBottom('新着の返信 その2');
    await page.reload();
    await expectAtBottom('新着の返信 その2');
  });
}

test('group chat reopens from IndexedDB while revalidating the same session', async ({ page, baseURL }) => {
  test.skip(!baseURL?.startsWith('http://127.0.0.1:'), 'synthetic local preview only');
  const group = { id: 'group-warm', title: '保存済みグループ' };
  const session = (token) => ({ token, role: 'owner', expiresAt: '2999-01-01T00:00:00Z' });
  await page.addInitScript((initial) => {
    if (!localStorage.getItem('ai:session:v1:staging')) {
      localStorage.setItem('ai:session:v1:staging', JSON.stringify(initial));
    }
  }, session('group-cache-test-session'));
  let held = null;
  let release;
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const req = route.request();
    const action = req.method() === 'POST' ? req.postDataJSON().action : new URL(req.url()).searchParams.get('action');
    const succeed = (data) => route.fulfill({ json: { ok: true, ...data } });
    if (action === 'list') return succeed({
      capabilities: { groupChat: true }, requests: [{ ...group, engine: 'group', status: 'replied', round: 1 }],
    });
    if (action === 'group_read') {
      const text = held ? await held : '前回の返信がキャッシュに残る';
      return succeed({ group, messages: [{ id: text, text, author: 'muse', createdAt: '2026-12-21T00:00:00Z' }] });
    }
    return route.abort();
  });
  await page.goto(`/ai/staging/${group.id}/group`);
  await expect(page.locator('.messages')).toContainText('前回の返信がキャッシュに残る');
  await expect.poll(() => page.evaluate(async (id) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('ai:db:v1:staging');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const req = db.transaction('threads').objectStore('threads').get(`group:${id}`);
        req.onsuccess = () => resolve(!!req.result);
        req.onerror = () => reject(req.error);
      });
    } finally { db.close(); }
  }, group.id)).toBe(true);

  held = new Promise((resolve) => { release = resolve; });
  await page.reload();
  await expect(page.locator('.messages')).toContainText('前回の返信がキャッシュに残る');
  await expect(page.locator('.thread-loading')).toHaveCount(0);
  release('取り直した返信');
  await expect(page.locator('.messages')).toContainText('取り直した返信');

  // Another signed-in session must not see the first session's saved body.
  await page.evaluate((different) => localStorage.setItem('ai:session:v1:staging', JSON.stringify(different)), session('other-session'));
  held = new Promise((resolve) => { release = resolve; });
  await page.reload();
  await expect(page.locator('.thread-loading')).toBeVisible();
  await expect(page.locator('.messages')).toHaveCount(0);
  release('別セッションの返信');
  await expect(page.locator('.messages')).toContainText('別セッションの返信');
});
