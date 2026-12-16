// 未読の返信があるあいだ、タブ名が「(n) AI」になり、読むと戻ること。
// 全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { result, listRequests } from '../src/lib/api.js';

let app;
let el;
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}
const mk = (id, round) => ({
  id, status: 'replied', round, engine: 'Muse',
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: id, preview: id,
});

beforeEach(() => {
  vi.useFakeTimers();
  window.scrollTo = vi.fn();
  document.title = 'AI｜テスト';
  window.history.pushState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  // c1 は返信を見た記録がある。c2 の第2ラウンドの返信は未読。
  localStorage.setItem('ai:seen:v1', JSON.stringify({ c1: { repliedRound: 1 }, c2: { repliedRound: 1 } }));
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [mk('c1', 1), mk('c2', 2)] }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'replied', round: id === 'c2' ? 2 : 1, title: id, engine: 'Muse',
    messages: [{ round: 1, direction: 'out', text: 'q', at: '2026-11-25T01:00:00.000Z' }],
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('tab title badge', () => {
  it('shows the unread count, clears after reading, and is restored on unmount', async () => {
    app = createApp(App);
    app.mount(el);
    await flush();
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    await flush();
    expect(document.title).toBe('(1) AI｜テスト');

    el.querySelector('.nav-menu').click();
    await flush();
    [...el.querySelectorAll('.request-row')].find((r) => r.textContent.includes('c2')).click();
    await flush();
    await flush();
    expect(document.title).toBe('AI｜テスト');

    app.unmount();
    app = null;
    expect(document.title).toBe('AI｜テスト');
  });
});
