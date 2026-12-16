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
import { listRequests, result } from '../src/lib/api.js';

const THREAD = {
  id: 'c1', status: 'pending', round: 1,
  created_at: '2026-12-16T01:00:00.000Z', last_activity_at: '2026-12-16T01:00:00.000Z',
  title: '', preview: 'プリフェッチ確認用の会話',
};

let app;
let el;

const mainListCalls = () =>
  listRequests.mock.calls.filter((c) => !(c[1] && c[1].kind)).length;
const threadResultCalls = () => result.mock.calls.filter((c) => c[1] === 'c1').length;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  // Seen storage initialized (empty): replies are unread until opened.
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  // 前のテストが会話を開いたURLが残っていると、マウント時の深リンク
  // 復元でその会話が自動的に開かれてしまう (開いている会話は
  // プリフェッチ対象外)。一覧のURLに戻してから始める。
  window.history.replaceState(null, '', '/ai/');
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mountToList() {
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
}

describe('unread reply prefetch', () => {
  it('fetches the thread body in the background as soon as the list flags it unread', async () => {
    let current = [{ ...THREAD }];
    listRequests.mockImplementation(async () => ({ ok: true, requests: current }));
    result.mockImplementation(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '',
      messages: [
        { round: 1, direction: 'out', text: '依頼です', at: '2026-12-16T01:00:00.000Z' },
        { round: 1, direction: 'in', text: '新着の返信です', at: '2026-12-16T01:05:00.000Z', msg_id: 'm1' },
      ],
    }));

    await mountToList();
    expect(threadResultCalls()).toBe(0);

    // A reply lands on the server; the next periodic refresh flags it
    // unread AND prefetches its body without any click.
    current = [{
      ...THREAD, status: 'replied', last_reply_id: 'm1',
      last_activity_at: '2026-12-16T01:05:00.000Z',
    }];
    await vi.advanceTimersByTimeAsync(20_000);
    await flush();
    expect(el.querySelector('.unread-dot')).not.toBeNull();
    expect(threadResultCalls()).toBe(1);

    // The same unread marker is not fetched again on the next refresh.
    await vi.advanceTimersByTimeAsync(20_000);
    await flush();
    expect(threadResultCalls()).toBe(1);

    // Opening the conversation shows the prefetched reply right away,
    // even if the confirming fetch is still in flight.
    let releaseOpen;
    result.mockImplementation(() => new Promise((resolve) => {
      releaseOpen = () => resolve({
        ok: true, id: 'c1', status: 'replied', round: 1, title: '',
        messages: [
          { round: 1, direction: 'out', text: '依頼です', at: '2026-12-16T01:00:00.000Z' },
          { round: 1, direction: 'in', text: '新着の返信です', at: '2026-12-16T01:05:00.000Z', msg_id: 'm1' },
        ],
      });
    }));
    el.querySelector('.request-row').click();
    await flush();
    expect(el.textContent).toContain('新着の返信です');
    releaseOpen();
    await flush();
    expect(el.textContent).toContain('新着の返信です');
  });

  it('does not prefetch while the conversation is open (its own polling covers it)', async () => {
    // タイムアウト状態の会話は詳細側が60秒間隔で取り直す。20秒の
    // 一覧更新では詳細側の取得は走らないので、増えた分はすべて
    // プリフェッチと見分けられる。
    let current = [{ ...THREAD, status: 'timeout' }];
    listRequests.mockImplementation(async () => ({ ok: true, requests: current }));
    result.mockImplementation(async () => ({
      ok: true, id: 'c1', status: 'timeout', round: 1, title: '',
      messages: [{ round: 1, direction: 'out', text: '依頼です', at: '2026-12-16T01:00:00.000Z' }],
    }));

    await mountToList();
    el.querySelector('.request-row').click();
    await flush();
    const callsWithThreadOpen = threadResultCalls();

    // A reply lands while the thread is open: the list refresh flags
    // it, but no prefetch runs for the open conversation.
    current = [{
      ...THREAD, status: 'replied', last_reply_id: 'm1',
      last_activity_at: '2026-12-16T01:05:00.000Z',
    }];
    await vi.advanceTimersByTimeAsync(20_000);
    await flush();
    expect(threadResultCalls()).toBe(callsWithThreadOpen);
  });

  it('retries on the next list refresh when the prefetch fails', async () => {
    let current = [{ ...THREAD }];
    let failFirst = true;
    listRequests.mockImplementation(async () => ({ ok: true, requests: current }));
    result.mockImplementation(async () => {
      if (failFirst) { failFirst = false; throw new Error('HTTP 500'); }
      return {
        ok: true, id: 'c1', status: 'replied', round: 1, title: '',
        messages: [
          { round: 1, direction: 'out', text: '依頼です', at: '2026-12-16T01:00:00.000Z' },
          { round: 1, direction: 'in', text: '新着の返信です', at: '2026-12-16T01:05:00.000Z', msg_id: 'm1' },
        ],
      };
    });

    await mountToList();
    current = [{
      ...THREAD, status: 'replied', last_reply_id: 'm1',
      last_activity_at: '2026-12-16T01:05:00.000Z',
    }];
    await vi.advanceTimersByTimeAsync(20_000);
    await flush();
    expect(threadResultCalls()).toBe(1); // 失敗した取得

    await vi.advanceTimersByTimeAsync(20_000);
    await flush();
    expect(threadResultCalls()).toBe(2); // 次の一覧更新で取り直し

    el.querySelector('.request-row').click();
    await flush();
    expect(el.textContent).toContain('新着の返信です');
  });
});
