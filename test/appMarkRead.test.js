// Instinct の返信を開いたら、サーバーへ既読を1回だけ伝える
// (RSS は未読の Instinct の返信だけ出す)。全てダミーデータ。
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
const reply = (engine) => ({
  ok: true, id: 'a', status: 'replied', round: 1, title: 'a', engine,
  messages: [
    { round: 1, direction: 'out', text: '依頼', at: '2026-12-10T00:00:00.000Z' },
    { round: 1, direction: 'in', text: '返信', at: '2026-12-10T00:01:00.000Z' },
  ],
});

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
});
afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('mark_read', () => {
  it('reports an opened Instinct reply once', async () => {
    result.mockResolvedValue(reply('instinct'));
    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();
    expect(markRead).toHaveBeenCalledTimes(1);
    expect(markRead.mock.calls[0][1]).toBe('a');
  });

  it('does not report Muse replies', async () => {
    result.mockResolvedValue(reply('muse'));
    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();
    expect(markRead).not.toHaveBeenCalled();
  });

  it('reports again when a later reply arrives in the same round', async () => {
    result.mockResolvedValue(reply('instinct'));
    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();
    expect(markRead).toHaveBeenCalledTimes(1);
    const later = reply('instinct');
    later.messages.push({ round: 1, direction: 'in', text: '本回答', at: '2026-12-10T00:05:00.000Z' });
    result.mockResolvedValue(later);
    await vi.advanceTimersByTimeAsync(61_000) // replied polling interval (60s);
    await flush();
    expect(markRead).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(61_000) // replied polling interval (60s);
    await flush();
    expect(markRead).toHaveBeenCalledTimes(2);
  });
});
