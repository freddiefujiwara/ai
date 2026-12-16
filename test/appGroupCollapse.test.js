// 一覧の日付グループは、ラベルを押して折りたためる。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(), searchRequests: vi.fn(),
  rename: vi.fn(), markRead: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests } from '../src/lib/api.js';

const mk = (id, at) => ({
  id, status: 'replied', round: 1, engine: 'Muse', created_at: at, last_activity_at: at, title: id, preview: id,
});
let app;
let el;
async function flush() { await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(0); }

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T00:10:00.000Z'));
  window.matchMedia = (q) => ({ matches: q.includes('900px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  window.history.pushState(null, '', '/ai/new');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockResolvedValue({ ok: true, requests: [mk('today1', '2026-12-10T00:05:00.000Z'), mk('old1', '2026-11-01T00:05:00.000Z')] });
});
afterEach(() => {
  if (app) app.unmount();
  app = null;
  delete window.matchMedia;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('date group collapse', () => {
  it('hides a group\'s rows when its label is tapped, and shows them again', async () => {
    app = createApp(App);
    app.mount(el);
    await flush(); await flush();
    expect(el.textContent).toContain('old1');
    const toggles = [...el.querySelectorAll('.group-toggle')];
    expect(toggles.length).toBeGreaterThanOrEqual(2);
    const last = toggles[toggles.length - 1];
    last.click();
    await nextTick();
    expect(el.textContent).not.toContain('old1');
    expect(el.textContent).toContain('today1');
    expect([...el.querySelectorAll('.group-toggle')].pop().getAttribute('aria-expanded')).toBe('false');
    [...el.querySelectorAll('.group-toggle')].pop().click();
    await nextTick();
    expect(el.textContent).toContain('old1');
  });
});
