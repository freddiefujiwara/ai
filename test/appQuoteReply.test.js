// 返信の「引用して返信」: 入力欄へ「> 」付きで引用する。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(), searchRequests: vi.fn(),
  rename: vi.fn(), markRead: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { result, listRequests } from '../src/lib/api.js';

let app;
let el;
async function flush() { await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(0); }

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
  result.mockResolvedValue({
    ok: true, id: 'a', status: 'replied', round: 1, title: 'a', engine: 'Muse',
    messages: [
      { round: 1, direction: 'out', text: '依頼', at: '2026-12-10T00:00:00.000Z' },
      { round: 1, direction: 'in', text: '一行目\n二行目', at: '2026-12-10T00:01:00.000Z' },
    ],
  });
});
afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('quote reply', () => {
  it('puts the reply into the draft with > and only on replies', async () => {
    app = createApp(App);
    app.mount(el);
    await flush(); await flush();
    const buttons = el.querySelectorAll('.bubble-quote');
    expect(buttons).toHaveLength(1);
    // 引用して返信 and コピー sit in one actions row so they share the same pill height
    const row = buttons[0].closest('.bubble-actions');
    expect(row).not.toBeNull();
    expect(row.querySelector('.copy-btn')).not.toBeNull();
    buttons[0].click();
    await nextTick();
    expect(el.querySelector('.composer textarea').value).toBe('> 一行目\n> 二行目\n\n');
  });
});
