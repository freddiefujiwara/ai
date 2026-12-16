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
import { listRequests, result, deleteRequest } from '../src/lib/api.js';
import { buildTranslateRequest } from '../src/lib/translate.js';

const T1_PROMPT = buildTranslateRequest('おはようございます。', { source: 'ja', target: 'en' });
const T2_PROMPT = buildTranslateRequest('Hello, history.', { target: 'ja' });
const HISTORY_ITEMS = [
  {
    id: 'th1', status: 'replied', round: 1,
    created_at: '2026-11-25T12:00:00.000Z', last_activity_at: '2026-11-25T12:05:00.000Z',
    title: '', preview: T1_PROMPT,
  },
  {
    id: 'th2', status: 'replied', round: 1,
    created_at: '2026-11-24T12:00:00.000Z', last_activity_at: '2026-11-24T12:05:00.000Z',
    title: '', preview: T2_PROMPT,
  },
];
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

function historyItems() {
  return [...el.querySelectorAll('.translate-history-item')];
}

function itemWith(text) {
  return historyItems().find((li) => li.textContent.includes(text));
}

function historyListCalls() {
  return listRequests.mock.calls.filter((c) => c[1] && c[1].kind === 'translate').length;
}

function tabNamed(name) {
  return [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes(name));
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
      return { ok: true, requests: HISTORY_ITEMS.map((r) => ({ ...r })) };
    }
    return { ok: true, requests: [] };
  });
  result.mockImplementation(async (token, id) => ({
    ok: true, id, status: 'replied', round: 1, title: '',
    messages: HISTORY_MESSAGES[id] || [],
  }));
  deleteRequest.mockImplementation(async () => ({ ok: true }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  confirmSpy.mockRestore();
  vi.useRealTimers();
  vi.clearAllMocks();
});

// The translate panel (with its history) is the default screen.
async function mountPanel() {
  app = createApp(App);
  app.mount(el);
  await flush();
  expect(el.querySelector('.translate-input')).not.toBeNull();
  expect(historyItems()).toHaveLength(2);
}

function openConfirm(item) {
  item.querySelector('.danger-btn').click();
  return flush();
}

function confirmButton(item, label) {
  return [...item.querySelectorAll('.delete-confirm-actions button')]
    .find((b) => b.textContent.includes(label));
}

describe('inline delete confirmation (translate history)', () => {
  it('opens the confirmation inside the history row instead of window.confirm, hiding the row buttons', async () => {
    await mountPanel();
    const first = itemWith('おはようございます。');
    await openConfirm(first);

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(deleteRequest).not.toHaveBeenCalled();
    const confirmBox = first.querySelector('.delete-confirm');
    expect(confirmBox).not.toBeNull();
    expect(confirmBox.textContent).toContain('この会話を削除しますか？メッセージもすべて削除されます。');
    expect(confirmBox.textContent).toContain('本当に削除');
    expect(confirmBox.textContent).toContain('キャンセル');
    // While the confirmation is open, the row button is gone and the
    // only danger button left is the confirmation's own 本当に削除.
    expect(first.querySelector('.translate-history-row')).toBeNull();
    const dangerBtns = [...first.querySelectorAll('.danger-btn')];
    expect(dangerBtns).toHaveLength(1);
    expect(dangerBtns[0].textContent).toContain('本当に削除');

    // Only one confirmation is expanded at a time: opening the
    // second row closes the first one.
    const second = itemWith('Hello, history.');
    await openConfirm(second);
    expect(itemWith('Good morning.').querySelector('.delete-confirm')).toBeNull();
    expect(second.querySelector('.delete-confirm')).not.toBeNull();
  });

  it('cancel closes the confirmation without deleting', async () => {
    await mountPanel();
    const first = itemWith('おはようございます。');
    await openConfirm(first);
    confirmButton(first, 'キャンセル').click();
    await flush();
    expect(deleteRequest).not.toHaveBeenCalled();
    expect(first.querySelector('.delete-confirm')).toBeNull();
    expect(first.querySelector('.translate-history-row')).not.toBeNull();
    expect(historyItems()).toHaveLength(2);
  });

  it('grays out the row while the delete is in flight, then removes it when the server accepts, without refetching the history', async () => {
    let release;
    deleteRequest.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    await mountPanel();
    const listCallsBefore = historyListCalls();

    const first = itemWith('おはようございます。');
    await openConfirm(first);
    confirmButton(first, '本当に削除').click();
    await flush();

    // The server delete has not answered yet: the row stays, grayed out
    // as 削除中 with its controls disabled.
    expect(deleteRequest).toHaveBeenCalledWith('dummy', 'th1');
    const grayed = itemWith('おはようございます。');
    expect(grayed).not.toBeUndefined();
    expect(grayed.classList.contains('deleting')).toBe(true);
    expect(grayed.textContent).toContain('削除中');
    expect(grayed.querySelector('.translate-history-row').disabled).toBe(true);
    expect(historyItems()).toHaveLength(2);

    // Once the server accepts the delete, the row goes.
    release({ ok: true });
    await flush();
    expect(itemWith('おはようございます。')).toBeUndefined();
    expect(historyItems()).toHaveLength(1);
    expect(historyListCalls()).toBe(listCallsBefore);
  });

  it('does not resurrect a deleted entry when the history is refetched with a stale response', async () => {
    await mountPanel();
    const first = itemWith('おはようございます。');
    await openConfirm(first);
    confirmButton(first, '本当に削除').click();
    await flush();
    expect(itemWith('おはようございます。')).toBeUndefined();

    // Leaving and re-entering the translate screen refetches the
    // history; the (stale) mock still returns the deleted entry,
    // but the tombstone keeps it out of the history.
    tabNamed('依頼').click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    tabNamed('翻訳').click();
    await flush();
    expect(historyListCalls()).toBeGreaterThan(1);
    expect(itemWith('おはようございます。')).toBeUndefined();
    expect(historyItems()).toHaveLength(1);
    expect(itemWith('Hello, history.')).not.toBeUndefined();
  });

  it('treats a not-found delete as already deleted without an error', async () => {
    deleteRequest.mockImplementation(async () => { throw new Error('request not found'); });
    await mountPanel();
    const first = itemWith('おはようございます。');
    await openConfirm(first);
    confirmButton(first, '本当に削除').click();
    await flush();
    expect(itemWith('おはようございます。')).toBeUndefined();
    expect(historyItems()).toHaveLength(1);
    expect(el.querySelector('.translate-history').textContent).not.toContain('削除できませんでした');
  });

  it('grays out the entry, retries, and lifts the gray-out with an error when every retry fails', async () => {
    deleteRequest.mockImplementation(async () => { throw new Error('HTTP 500'); });
    await mountPanel();
    const first = itemWith('おはようございます。');
    await openConfirm(first);
    confirmButton(first, '本当に削除').click();
    await flush();
    // Grayed out while the delete is being retried.
    expect(itemWith('おはようございます。').classList.contains('deleting')).toBe(true);

    await vi.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(deleteRequest).toHaveBeenCalledTimes(5);
    const restored = itemWith('おはようございます。');
    expect(restored).not.toBeUndefined();
    expect(restored.classList.contains('deleting')).toBe(false);
    expect(historyItems()).toHaveLength(2);
    expect(el.querySelector('.translate-history').textContent).toContain('削除できなかった会話があります');
  });

  it('the delete button does not load the entry into the panes; the row button still does', async () => {
    await mountPanel();
    const first = itemWith('おはようございます。');
    await openConfirm(first);
    // Opening the delete confirmation must not restore the panes.
    expect(el.querySelector('.translate-input').value).toBe('');
    expect(el.querySelector('.translate-output').textContent).not.toContain('Good morning.');
    confirmButton(first, 'キャンセル').click();
    await flush();

    first.querySelector('.translate-history-row').click();
    await flush();
    expect(el.querySelector('.translate-input').value).toBe('おはようございます。');
    expect(el.querySelector('.translate-output').textContent).toContain('Good morning.');
  });
});
