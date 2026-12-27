import { test, expect } from "@playwright/test";

test("group chat: Drive attachment, mention routing, and confirmed replies survive reload", async ({ page }) => {
  const at = "2026-12-19T08:00:00.000Z";
  const notes = "今日の写真";
  const sessionToken = "group-fixture-session";
  const fixtureUpload = { fileId: "group-fixture-image", name: "test.png", url: "https://lh3.googleusercontent.com/d/group-fixture-image" };
  let group;
  let finalReady = false;
  let lostAttachmentResponse = true;
  const sent = [];
  const calls = [];
  const messages = [];
  await page.clock.install({ time: new Date(at) });
  await page.route(/^https:\/\/(?:accounts\.google\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) => route.abort());
  await page.addInitScript((token) => {
    localStorage.setItem("ai:session:v1:staging", JSON.stringify({ token, role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }));
  }, sessionToken);

  // All API requests, including uploads and posting, are fixtures, never live.
  await page.route(/script\.google\.com\/macros\//, async (route) => {
    const request = route.request();
    const search = new URL(request.url()).searchParams;
    const body = request.method() === "POST" ? request.postDataJSON() : null;
    const action = body?.action ?? search.get("action");
    const succeed = (obj = {}) => route.fulfill({ json: { ok: true, ...obj } });
    calls.push({ action, method: request.method(), search: search.toString() });
    switch (action) {
      case "list": return succeed({ requests: group ? [{
        id: group.id, title: group.title, engine: "group", status: "pending", round: 1,
        created_at: at, last_activity_at: at, preview: "",
      }] : [], capabilities: { groupChat: true } });
      case "group_list": return succeed({ groups: group ? [group] : [] });
      case "group_create":
        group = { id: body.clientGroupId, title: body.title, updatedAt: at };
        return succeed({ group });
      case "group_read": {
        const snapshot = messages.map((m) => ({ ...m, ...(finalReady && m.deliveries?.length
          ? { deliveries: [{ recipient: "muse", state: "final" }] } : {}) }));
        if (finalReady) snapshot.push({ id: "reply-1", author: "muse", text: "写真を確認したテスト返信", createdAt: "2026-12-19T08:00:05.000Z" });
        return succeed({ group, messages: snapshot });
      }
      case "upload": return succeed({ attachment: fixtureUpload });
      case "group_send": {
        sent.push(body);
        const message = {
          id: "sent-" + sent.length,
          clientMessageId: body.clientMessageId, author: "user", text: body.text, createdAt: at,
          attachments: body.attachments.length ? [fixtureUpload] : [],
          deliveries: body.text.startsWith("@Muse") ? [{ recipient: "muse", state: "sent" }] : [],
        };
        messages.push(message);
        if (body.attachments.length && lostAttachmentResponse) {
          lostAttachmentResponse = false;
          return route.abort("failed");
        }
        return succeed({ message });
      }
      default: return route.fulfill({ json: { ok: false, error: "unexpected fixture request" } });
    }
  });
  await page.goto("/ai/staging/");
  await page.getByRole("tab", { name: "依頼", exact: true }).click();
  await page.getByRole("button", { name: /グループ/ }).click();
  await page.locator(".composer textarea").fill(notes);
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.locator(".thread-title")).toHaveText(notes);
  await expect(page).toHaveURL(/\/ai\/staging\/[a-f0-9]+\/group$/);
  
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVQIHWMYAAAAAgAB7eKaogAAAABJRU5ErkJggg==", "base64");
  await page.locator(".composer .attach-input").setInputFiles({ name: "test.png", mimeType: "image/png", buffer: png });
  const submit = page.getByRole("button", { name: "送信", exact: true });
  await expect(submit).toBeEnabled();
  await submit.click();
  // A lost acknowledgment must reconcile through changed read state, without a second POST.
  await expect(page.getByRole("link", { name: "test.png" })).toHaveAttribute("href", fixtureUpload.url);
  await expect(page.locator(".messages .bubble")).toHaveCount(2);
  expect(sent[1]).toMatchObject({ sessionToken, groupId: group.id, text: "", attachments: [{ fileId: fixtureUpload.fileId }] });

  await page.getByRole("textbox", { name: "発言", exact: true }).fill("@");
  await page.getByRole("option", { name: "@Muse", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "発言", exact: true })).toHaveValue("@Muse ");
  await page.getByRole("textbox", { name: "発言", exact: true }).fill("@Muse 写真を使ってください");
  await submit.click();
  await expect(page.getByText("Muse：返信待ち")).toBeVisible();
  finalReady = true;
  await page.clock.runFor(75_000); // group polling interval (60s)
  await expect(page.getByText("Muse：回答済み")).toBeVisible();
  await expect(page.getByText("写真を確認したテスト返信")).toBeVisible();
  await page.reload();
  await expect(page.getByText("写真を確認したテスト返信")).toBeVisible();
  await expect(page.locator(".messages .bubble")).toHaveCount(4);
  expect(sent).toHaveLength(3);
  expect(calls.filter(({ action }) => action?.startsWith("group_")).every(({ method, search }) => method === "POST" && search === "")).toBe(true);
});

// CI: run required checks for this PR.

for (const lostAction of ["group_create", "group_send"]) {
  test(`new group reuses its first submission after a lost ${lostAction} response`, async ({ page }) => {
    const title = "再試行テスト";
    const text = title + "\nテスト用の初回発言";
    const at = "2026-12-19T08:00:00.000Z";
    const creates = [];
    const sends = [];
    const rooms = new Map();
    const messages = new Map();
    let lost = false;
    await page.route(/^https:\/\/(?:accounts\.google\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) => route.abort());
    await page.addInitScript(() => {
      localStorage.setItem("ai:session:v1:staging", JSON.stringify({ token: "group-first-post-fixture", role: "owner", expiresAt: "2999-01-01T00:00:00.000Z" }));
    });
    await page.route(/script\.google\.com\/macros\//, async (route) => {
      const request = route.request();
      const body = request.method() === "POST" ? request.postDataJSON() : null;
      const action = body?.action ?? new URL(request.url()).searchParams.get("action");
      const ok = (fields = {}) => route.fulfill({ json: { ok: true, ...fields } });
      const acknowledge = (fields) => {
        if (action === lostAction && !lost) { lost = true; return route.abort("failed"); }
        return ok(fields);
      };
      switch (action) {
        case "list": return ok({ requests: [], capabilities: { groupChat: true } });
        case "group_create": {
          creates.push(body.clientGroupId);
          const group = { id: body.clientGroupId, title: body.title, updatedAt: at };
          rooms.set(group.id, group);
          return acknowledge({ group });
        }
        case "group_send": {
          sends.push([body.groupId, body.clientMessageId]);
          const key = body.groupId + ":" + body.clientMessageId;
          const message = { id: key, clientMessageId: body.clientMessageId, author: "user", text: body.text, createdAt: at };
          messages.set(key, message);
          return acknowledge({ message });
        }
        case "group_read": return ok({ group: rooms.get(body.groupId), messages: [...messages.values()] });
        default: return route.fulfill({ json: { ok: false, error: "unexpected fixture request" } });
      }
    });
    await page.goto("/ai/staging/");
    await page.getByRole("tab", { name: "依頼", exact: true }).click();
    await page.getByRole("button", { name: /グループ/ }).click();
    const draft = page.locator(".composer textarea");
    const submit = page.locator(".composer button[type=submit]");
    await draft.fill(text);
    await submit.click();
    await expect(page.getByText(/最初の発言を確認できませんでした/)).toBeVisible();
    await page.reload();
    await draft.fill(text + "（変更）");
    await submit.click();
    await expect(page.getByText(/前の送信結果が未確認です/)).toBeVisible();
    expect(creates).toHaveLength(1);
    expect(sends).toHaveLength(lostAction === "group_send" ? 1 : 0);
    await draft.fill(text);
    await submit.click();
    await expect(page.locator(".thread-title")).toHaveText(title);
    await expect(page.locator(".messages .bubble")).toHaveCount(1);
    expect(creates).toHaveLength(lostAction === "group_create" ? 2 : 1);
    expect(sends).toHaveLength(lostAction === "group_send" ? 2 : 1);
    expect(new Set(creates).size).toBe(1);
    expect(new Set(sends.map((pair) => JSON.stringify(pair))).size).toBe(1);
    expect(rooms.size).toBe(1);
    expect(messages.size).toBe(1);
  });
}
