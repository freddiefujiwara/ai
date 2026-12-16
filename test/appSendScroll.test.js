// 送信直後に「最新へ」と同じ位置へ移る (サーバーの受付は待たない)。
// 失敗時は文が入力欄へ戻り、受信だけの更新では表示位置を維持する。
// 全てダミーデータ。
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
import { listRequests, answer, result } from '../src/lib/api.js';

const THREAD = {
  id: 'c1', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview: '最初の質問',
};
const FIRST = [
  { round: 1, direction: 'out', text: '最初の質問', at: '2026-11-25T01:00:00.000Z' },
  { round: 1, direction: 'in', text: '最初の回答', at: '2026-11-25T01:00:05.000Z' },
];

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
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
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD }] }));
  window.scrollTo = vi.fn();
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function openThread() {
  result.mockImplementation(async () => ({
    ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: FIRST.map((m) => ({ ...m })),
  }));
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelector('.request-row').click();
  await flush();
}

function setDraft(text) {
  const ta = el.querySelector('.composer textarea');
  ta.value = text;
  ta.dispatchEvent(new Event('input'));
}

// メッセージ欄 (.messages) の scrollTop への代入を記録する。
function watchPins(pins) {
  const proto = Element.prototype;
  const orig = Object.getOwnPropertyDescriptor(proto, 'scrollTop');
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get() { return 0; },
    set(v) { if (this.classList && this.classList.contains('messages')) pins.push(v); },
  });
  return () => { if (orig) Object.defineProperty(proto, 'scrollTop', orig); };
}

// ユーザーが上へスクロールして過去を読んでいる状態にする
// (最新の吹き出しが入力欄より下に見えている = 最新ではない)。
function scrollUpAwayFromLatest(isAtBottom = () => false) {
  const proto = Element.prototype;
  const orig = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function () {
    if (this.classList && this.classList.contains('composer')) {
      return { top: 100, bottom: 160, left: 0, right: 0, width: 0, height: 60 };
    }
    if (this.classList && this.classList.contains('bubble')) {
      return isAtBottom()
        ? { top: 0, bottom: 100, left: 0, right: 0, width: 0, height: 100 }
        : { top: 900, bottom: 1000, left: 0, right: 0, width: 0, height: 100 };
    }
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
  };
  el.querySelector('.thread-screen .messages').dispatchEvent(new Event('scroll'));
  return () => { proto.getBoundingClientRect = orig; };
}

describe('scroll follows a send right away', () => {
  it('moves to the latest (like the 最新へ button) right when a queued send starts', async () => {
    const pins = [];
    const unwatch = watchPins(pins);
    await openThread();
    await vi.advanceTimersByTimeAsync(3000); // 着地の追従を終わらせる
    await flush();
    pins.length = 0;
    const restore = scrollUpAwayFromLatest(() => pins.length > 0);
    await flush();
    const toLatest = () => el.querySelector('.to-latest');
    expect(toLatest()).toBeTruthy(); // 「↓ 最新へ」が出ている
    pins.length = 0;
    answer.mockImplementation(() => new Promise(() => {})); // サーバーの受付は保留
    result.mockImplementation(() => new Promise(() => {})); // 取り直しは保留
    setDraft('届いたら最新へ');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    expect(answer).toHaveBeenCalledTimes(1);
    // 受付を待たず、送信直後に最新へピンされ、「↓ 最新へ」は消える。
    expect(pins.length).toBeGreaterThan(0);
    expect(toLatest()).toBeFalsy();
    restore();
    unwatch();
  });

  it('holds latest briefly across layout changes, until the reader scrolls', async () => {
    const pins = [];
    const unwatch = watchPins(pins);
    await openThread();
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    const restore = scrollUpAwayFromLatest(() => pins.length > 0);
    try {
      pins.length = 0;
      await flush();
      answer.mockResolvedValue({ ok: true, id: 'c1', status: 'pending', round: 2 });
      result.mockImplementation(() => new Promise(() => {}));
      setDraft('高さが変わっても最新を表示する');
      await flush();
      el.querySelector('.composer .primary-btn').click();
      await flush();
      expect(pins.length).toBeGreaterThan(0);
      pins.length = 0;
      await vi.advanceTimersByTimeAsync(210);
      expect(pins.length).toBeGreaterThan(0);
      pins.length = 0;
      window.dispatchEvent(new Event('wheel'));
      await vi.advanceTimersByTimeAsync(1500);
      expect(pins).toEqual([]);
    } finally {
      restore();
      unwatch();
    }
  });

  it('returns the text to the composer when the send ultimately fails', async () => {
    const pins = [];
    const unwatch = watchPins(pins);
    await openThread();
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    const restore = scrollUpAwayFromLatest();
    await flush();
    const toLatest = () => el.querySelector('.to-latest');
    expect(toLatest()).toBeTruthy();
    pins.length = 0;
    answer.mockRejectedValue(new Error('boom'));
    setDraft('届かない文');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    // 結果が分かる前の送信直後に、最新へ移る。
    expect(pins.length).toBeGreaterThan(0);
    pins.length = 0;
    // 自動再送 (2s, 4s, 8s, 16s) を全部失敗させる。
    for (const ms of [2000, 4000, 8000, 16000]) {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    }
    expect(answer).toHaveBeenCalledTimes(5);
    expect(el.textContent).toContain('送信できませんでした');
    // 失敗した文は入力欄へ戻る。
    expect(el.querySelector('.composer textarea').value).toBe('届かない文');
    restore();
    unwatch();
  });
});
