// 会話を開いた直後、高さが後から変わっても最新へ戻し直す。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), markRead: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { result, listRequests, markRead } from '../src/lib/api.js';

let app;
let el;
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T00:10:00.000Z'));
  window.history.pushState(null, '', '/ai/a');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockResolvedValue({ ok: true, requests: [] });
  markRead.mockResolvedValue({ ok: true });
  window.scrollTo = vi.fn();
});
afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('thread landing', () => {
  it('keeps re-pinning to the latest for a moment after opening', async () => {
    result.mockResolvedValue({
      ok: true, id: 'a', status: 'replied', round: 1, title: 'a', engine: 'instinct',
      messages: [
        { round: 1, direction: 'out', text: '依頼', at: '2026-12-10T00:00:00.000Z' },
        { round: 1, direction: 'in', text: '返信', at: '2026-12-10T00:01:00.000Z' },
      ],
    });
    // 固定レイアウトでは window ではなくメッセージ欄 (.messages) を最新へ動かす。
    const pins = [];
    const proto = Element.prototype;
    const orig = Object.getOwnPropertyDescriptor(proto, 'scrollTop');
    Object.defineProperty(proto, 'scrollTop', {
      configurable: true,
      get() { return 0; },
      set(v) { if (this.classList && this.classList.contains('messages')) pins.push(v); },
    });
    try {
    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();
    const early = pins.length;
    expect(early).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(pins.length).toBeGreaterThan(early);
    await vi.advanceTimersByTimeAsync(3000);
    const settled = pins.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(pins.length).toBe(settled);
    } finally {
      if (orig) Object.defineProperty(proto, 'scrollTop', orig);
    }
  });
});
