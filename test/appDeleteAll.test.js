import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(),
  shareLogin: vi.fn(),
  issueShareLink: vi.fn(),
  ask: vi.fn(),
  answer: vi.fn(),
  result: vi.fn(),
  listRequests: vi.fn(),
  rename: vi.fn(),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, result, deleteRequest, deleteAllRequests } from '../src/lib/api.js';
import { buildTranslateRequest } from '../src/lib/translate.js';

const C1 = {
  id: 'c1', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview: '一件目の会話',
};
const C2 = {
  id: 'c2', status: 'replied', round: 2,
  created_at: '2026-11-25T02:00:00.000Z', last_activity_at: '2026-11-25T02:00:00.000Z',
  title: '二件目の会話', preview: '二件目のプレビュー',
};
const T1_PROMPT = buildTranslateRequest('おはようございます。', { source: 'ja', target: 'en' });
const T2_PROMPT = buildTranslateRequest('Hello, history.', { target: 'ja' });
const TH1 = {
  id: 'th1', status: 'replied', round: 1,
  created_at: '2026-11-25T12:00:00.000Z', last_activity_at: '2026-11-25T12:05:00.000Z',
  title: '', preview: T1_PROMPT,
};
const TH2 = {
  id: 'th2', status: 'replied', round: 1,
  created_at: '2026-11-24T12:00:00.000Z', last_activity_at: '2026-11-24T12:05:00.000Z',
  title: '', preview: T2_PROMPT,
};
const HISTORY_MESSAGES = {
  th1: [
    { round: 1, direction: 'out', text: T1_PROMPT, at: '2026-11-25T12:00:00.000Z' },
    { round: 1, direction: 'in', text: 'Good morning.', at: '2026-11-25T12:05:00.000Z' },
  ],
  th2: [
    { round: 1, direction: 'out', text: T2_PROMPT, at: '2026-11-24T12:00:00.000Z' },
    { round: 1, direction: 'in', text: 'こんにちは、履歴。', at: '2026-11-24T12:05:00.000Z' },
  ],
};

let app;
let el;
let confirmSpy;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

function tabNamed(name) {
  return [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes(name));
}

function chatItems() {
  return [...el.querySelectorAll('.request-item')];
}

function historyItems() {
  return [...el.querySelectorAll('.translate-history-item')];
}

function deleteAllButtonIn(scope) {
  return [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === '全削除');
}

function confirmIn(scope) {
  return [...scope.querySelectorAll('.delete-confirm')]
    .find((d) => d.textContent.includes('削除しますか')) || null;
}

function confirmButton(confirmBox, label) {
  return [...confirmBox.querySelectorAll('button')].find((b) => b.textContent.includes(label));
}

function deletedIds() {
  return deleteRequest.mock.calls.map((c) => c[1]);
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
  listRequests.mockImplementation(async (token, opts) => {
    if (opts && opts.kind === 'translate') {
      return { ok: true, requests: [{ ...TH1 }, { ...TH2 }] };
    }
    return { ok: true, requests: [{ ...C1 }, { ...C2 }] };
  });
  result.mockImplementation(async (token, id) => ({
    ok: true, id, status: 'replied', round: 1, title: '',
    messages: HISTORY_MESSAGES[id] || [],
  }));
  deleteRequest.mockImplementation(async () => ({ ok: true }));
  deleteAllRequests.mockImplementation(async (token, kind) => ({ ok: true, kind, deleted: 2 }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  confirmSpy.mockRestore();
  vi.useRealTimers();
  vi.clearAllMocks();
});

// The default screen is the translate panel (history loaded).
async function mountApp() {
  app = createApp(App);
  app.mount(el);
  await flush();
  expect(historyItems()).toHaveLength(2);
}

async function mountList() {
  await mountApp();
  tabNamed('依頼').click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  expect(chatItems()).toHaveLength(2);
}

describe('delete all (chat list)', () => {
  it('opens an inline confirmation with the count instead of window.confirm; cancel deletes nothing', async () => {
    await mountList();
    const btn = deleteAllButtonIn(el);
    expect(btn).not.toBeUndefined();
    btn.click();
    await flush();

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(deleteRequest).not.toHaveBeenCalled();
    expect(deleteAllRequests).not.toHaveBeenCalled();
    const confirmBox = confirmIn(el.querySelector('.list-actions'));
    expect(confirmBox).not.toBeNull();
    expect(confirmBox.textContent).toContain('すべての会話（2件）を削除しますか？');
    expect(confirmBox.textContent).toContain('メッセージもすべて削除されます。');
    // The 全削除 button itself is replaced by the confirmation.
    expect(deleteAllButtonIn(el)).toBeUndefined();

    confirmButton(confirmBox, 'キャンセル').click();
    await flush();
    expect(deleteRequest).not.toHaveBeenCalled();
    expect(deleteAllRequests).not.toHaveBeenCalled();
    expect(confirmIn(el)).toBeNull();
    expect(deleteAllButtonIn(el)).not.toBeUndefined();
    expect(chatItems()).toHaveLength(2);
  });

  it('grays out every row as 削除中 until the server-side delete_all answers, then removes them', async () => {
    let releaseAll;
    deleteAllRequests.mockImplementation(() => new Promise((resolve) => { releaseAll = resolve; }));
    await mountList();

    deleteAllButtonIn(el).click();
    await flush();
    confirmButton(confirmIn(el.querySelector('.list-actions')), 'すべて削除').click();
    await flush();

    expect(deleteAllRequests).toHaveBeenCalledTimes(1);
    expect(deleteAllRequests).toHaveBeenCalledWith('dummy', 'chat');
    expect(deleteRequest).not.toHaveBeenCalled();
    // The rows stay on screen, grayed out and disabled, until the server
    // accepts the delete.
    expect(chatItems()).toHaveLength(2);
    for (const item of chatItems()) {
      expect(item.classList.contains('deleting')).toBe(true);
      expect(item.textContent).toContain('削除中');
      expect(item.querySelector('button').disabled).toBe(true);
    }

    releaseAll({ ok: true, kind: 'chat', deleted: 2 });
    await flush();
    expect(chatItems()).toHaveLength(0);
    expect(el.textContent).toContain('まだ会話がありません');

    // A stale refresh does not resurrect the deleted conversations.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(chatItems()).toHaveLength(0);
    expect(deleteAllButtonIn(el)).toBeUndefined();
  });

  it('shows "20件以上" instead of a bare "20件" when the known count hits the server list cap', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `c${i}`, status: 'replied', round: 1,
      created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
      title: '', preview: `ダミー会話${i}`,
    }));
    listRequests.mockImplementation(async (token, opts) => (
      opts && opts.kind === 'translate'
        ? { ok: true, requests: [] }
        : { ok: true, requests: many.map((r) => ({ ...r })) }
    ));
    app = createApp(App);
    app.mount(el);
    await flush();
    tabNamed('依頼').click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    expect(chatItems()).toHaveLength(20);

    deleteAllButtonIn(el).click();
    await flush();
    const confirmBox = confirmIn(el.querySelector('.list-actions'));
    expect(confirmBox.textContent).toContain('すべての会話（20件以上）を削除しますか？');
    expect(confirmBox.textContent).not.toContain('（20件）');
  });

  it('keeps the rows grayed out and falls back to per-id deletes when the backend has no delete_all; each row disappears as the server accepts it', async () => {
    deleteAllRequests.mockRejectedValue(new Error('unknown action'));
    const releases = [];
    deleteRequest.mockImplementation(() => new Promise((resolve) => { releases.push(resolve); }));
    await mountList();

    deleteAllButtonIn(el).click();
    await flush();
    confirmButton(confirmIn(el.querySelector('.list-actions')), 'すべて削除').click();
    await flush();

    // Both rows stay on screen, grayed out, until each server delete
    // answers.
    expect(chatItems()).toHaveLength(2);
    for (const item of chatItems()) {
      expect(item.classList.contains('deleting')).toBe(true);
      expect(item.textContent).toContain('削除中');
    }
    expect(deletedIds()).toEqual(['c1']);

    releases[0]({ ok: true });
    await flush();
    expect(chatItems()).toHaveLength(1);
    expect(chatItems()[0].textContent).toContain('二件目の会話');
    expect(chatItems()[0].classList.contains('deleting')).toBe(true);
    expect(deletedIds()).toEqual(['c1', 'c2']);
    releases[1]({ ok: true });
    await flush();
    expect(chatItems()).toHaveLength(0);
    expect(deleteAllButtonIn(el)).toBeUndefined();

    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(chatItems()).toHaveLength(0);
  });

  it('only deletes the chat kind and leaves the translate history untouched', async () => {
    await mountList();
    deleteAllButtonIn(el).click();
    await flush();
    confirmButton(confirmIn(el.querySelector('.list-actions')), 'すべて削除').click();
    await flush();
    expect(deleteAllRequests).toHaveBeenCalledTimes(1);
    expect(deleteAllRequests).toHaveBeenCalledWith('dummy', 'chat');
    expect(chatItems()).toHaveLength(0);

    tabNamed('翻訳').click();
    await flush();
    expect(historyItems()).toHaveLength(2);
  });

  it('grays out every conversation, then restores the one that never deletes and reports it (fallback path)', async () => {
    deleteAllRequests.mockRejectedValue(new Error('unknown action'));
    deleteRequest.mockImplementation(async (token, id) => {
      if (id === 'c2') throw new Error('HTTP 500');
      return { ok: true };
    });
    await mountList();
    deleteAllButtonIn(el).click();
    await flush();
    confirmButton(confirmIn(el.querySelector('.list-actions')), 'すべて削除').click();
    await flush();
    // The row that deletes disappears; the failing one stays grayed out.
    expect(chatItems()).toHaveLength(1);
    expect(chatItems()[0].textContent).toContain('二件目の会話');
    expect(chatItems()[0].classList.contains('deleting')).toBe(true);

    await vi.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(chatItems()).toHaveLength(1);
    expect(chatItems()[0].textContent).toContain('二件目の会話');
    expect(chatItems()[0].classList.contains('deleting')).toBe(false);
    expect(el.textContent).toContain('削除できなかった会話があります');
  });
});

describe('delete all (translate history)', () => {
  it('opens an inline confirmation with the count; cancel deletes nothing', async () => {
    await mountApp();
    const history = el.querySelector('.translate-history');
    const btn = deleteAllButtonIn(history);
    expect(btn).not.toBeUndefined();
    btn.click();
    await flush();

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(deleteRequest).not.toHaveBeenCalled();
    expect(deleteAllRequests).not.toHaveBeenCalled();
    const confirmBox = confirmIn(history);
    expect(confirmBox).not.toBeNull();
    expect(confirmBox.textContent).toContain('翻訳履歴をすべて（2件）削除しますか？');
    expect(deleteAllButtonIn(history)).toBeUndefined();

    confirmButton(confirmBox, 'キャンセル').click();
    await flush();
    expect(deleteRequest).not.toHaveBeenCalled();
    expect(deleteAllRequests).not.toHaveBeenCalled();
    expect(historyItems()).toHaveLength(2);
    expect(deleteAllButtonIn(history)).not.toBeUndefined();
  });

  it('grays out every history entry as 削除中 until the server-side delete_all answers, then removes them; the chat list stays untouched', async () => {
    let releaseAll;
    deleteAllRequests.mockImplementation(() => new Promise((resolve) => { releaseAll = resolve; }));
    await mountApp();
    const history = el.querySelector('.translate-history');
    deleteAllButtonIn(history).click();
    await flush();
    confirmButton(confirmIn(history), 'すべて削除').click();
    await flush();
    expect(deleteAllRequests).toHaveBeenCalledTimes(1);
    expect(deleteAllRequests).toHaveBeenCalledWith('dummy', 'translate');
    expect(deleteRequest).not.toHaveBeenCalled();
    // The entries stay on screen, grayed out and disabled, until the
    // server accepts the delete.
    expect(historyItems()).toHaveLength(2);
    for (const item of historyItems()) {
      expect(item.classList.contains('deleting')).toBe(true);
      expect(item.textContent).toContain('削除中');
      expect(item.querySelector('button').disabled).toBe(true);
    }

    releaseAll({ ok: true, kind: 'translate', deleted: 2 });
    await flush();
    expect(historyItems()).toHaveLength(0);
    expect(history.textContent).toContain('まだ翻訳履歴がありません');

    tabNamed('依頼').click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    expect(chatItems()).toHaveLength(2);
  });

  it('does not resurrect deleted entries when the history is refetched with a stale response', async () => {
    await mountApp();
    const history = el.querySelector('.translate-history');
    deleteAllButtonIn(history).click();
    await flush();
    confirmButton(confirmIn(history), 'すべて削除').click();
    await flush();
    expect(historyItems()).toHaveLength(0);

    // Leaving and re-entering the translate screen refetches the
    // history; the stale mock still returns the deleted entries,
    // but the tombstones keep them out.
    tabNamed('依頼').click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    tabNamed('翻訳').click();
    await flush();
    expect(historyItems()).toHaveLength(0);
  });

  it('restores the entry that never deletes and reports it on the translate screen (fallback path)', async () => {
    deleteAllRequests.mockRejectedValue(new Error('unknown action'));
    deleteRequest.mockImplementation(async (token, id) => {
      if (id === 'th2') throw new Error('HTTP 500');
      return { ok: true };
    });
    await mountApp();
    const history = el.querySelector('.translate-history');
    deleteAllButtonIn(history).click();
    await flush();
    confirmButton(confirmIn(history), 'すべて削除').click();
    await flush();
    // The entry that deletes disappears; the failing one stays grayed out.
    expect(historyItems()).toHaveLength(1);
    expect(historyItems()[0].textContent).toContain('Hello, history.');
    expect(historyItems()[0].classList.contains('deleting')).toBe(true);

    await vi.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(historyItems()).toHaveLength(1);
    expect(historyItems()[0].textContent).toContain('Hello, history.');
    expect(historyItems()[0].classList.contains('deleting')).toBe(false);
    expect(history.textContent).toContain('削除できなかった会話があります');
  });
});

describe('delete all (empty states)', () => {
  it('shows no delete-all button when there is nothing to delete', async () => {
    listRequests.mockImplementation(async () => ({ ok: true, requests: [] }));
    app = createApp(App);
    app.mount(el);
    await flush();
    expect(historyItems()).toHaveLength(0);
    expect(deleteAllButtonIn(el)).toBeUndefined();

    tabNamed('依頼').click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    expect(chatItems()).toHaveLength(0);
    expect(el.textContent).toContain('まだ会話がありません');
    expect(deleteAllButtonIn(el)).toBeUndefined();
  });
});
