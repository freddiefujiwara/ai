// 一覧の検索は、題名・先頭行 (端末内) に加えて、本文の検索 (サーバー) に
// ヒットした会話も出す。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(), searchRequests: vi.fn(),
  rename: vi.fn(), markRead: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, searchRequests } from '../src/lib/api.js';

const mk = (id, title) => ({
  id, status: 'replied', round: 1, engine: 'Muse',
  created_at: '2026-12-10T00:00:00.000Z', last_activity_at: '2026-12-10T00:00:00.000Z', title, preview: title,
});
let app;
let el;
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T00:10:00.000Z'));
  window.matchMedia = (q) => ({
    matches: q.includes('900px'), media: q,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  window.history.pushState(null, '', '/ai/new');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockResolvedValue({ ok: true, requests: [mk('a', 'alpha'), mk('b', 'beta'), mk('c', 'gamma')] });
});
afterEach(() => {
  if (app) app.unmount();
  app = null;
  delete window.matchMedia;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function type(value) {
  const input = el.querySelector('.list-search');
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await nextTick();
  await vi.advanceTimersByTimeAsync(500);
  await flush();
}
const rows = () => [...el.querySelectorAll('.req-row, .request-row, li')].length;

describe('body search', () => {
  it('adds server body hits to the local title filter', async () => {
    searchRequests.mockResolvedValue({ ok: true, requests: [{ id: 'c', matches: 1, snippet: 'x' }] });
    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();
    await type('alpha');
    expect(searchRequests).toHaveBeenCalledTimes(1);
    expect(searchRequests.mock.calls[0][1]).toBe('alpha');
    const text = el.textContent;
    expect(text).toContain('alpha');
    expect(text).toContain('gamma'); // body hit
    expect(text).not.toContain('beta');
  });

  it('falls back to the local filter when the search fails', async () => {
    searchRequests.mockRejectedValue(new Error('unknown action'));
    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();
    await type('beta');
    expect(el.textContent).toContain('beta');
    expect(el.textContent).not.toContain('alpha');
    expect(rows()).toBeGreaterThan(0);
  });
});
