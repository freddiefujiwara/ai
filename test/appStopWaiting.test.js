// 「待つのをやめる」: 返信待ちの会話で5秒ごとの取り直しを止め、待ち表示を
// 畳む。「また待つ」で戻る。全てダミーデータ。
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

beforeEach(() => {
  vi.useFakeTimers();
  window.scrollTo = vi.fn();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({
    ok: true,
    requests: [{
      id: 'c1', status: 'pending', round: 1, engine: 'Muse',
      created_at: new Date().toISOString(), last_activity_at: new Date().toISOString(), title: '', preview: '質問',
    }],
  }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'pending', round: 1, title: '', engine: 'Muse',
    messages: [{ round: 1, direction: 'out', text: '質問', at: new Date().toISOString() }],
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('stop waiting', () => {
  it('slows polling and folds the waiting note; 「また待つ」 brings it back', async () => {
    app = createApp(App);
    app.mount(el);
    await flush();
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu').click();
    await flush();
    el.querySelector('.request-row').click();
    await flush();
    await flush();
    expect(el.querySelector('.pending-note .typing-dots')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(15_000);
    const before = result.mock.calls.length;
    expect(before).toBeGreaterThanOrEqual(3);

    el.querySelector('.stop-wait').click();
    await flush();
    expect(el.querySelector('.pending-note.stopped')).not.toBeNull();
    expect(el.querySelector('.pending-note .typing-dots')).toBeNull();
    const afterStop = result.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(result.mock.calls.length).toBe(afterStop);
    // Still checks, slowly, so a reply that arrives later is shown.
    await vi.advanceTimersByTimeAsync(31_000);
    expect(result.mock.calls.length).toBeGreaterThan(afterStop);

    el.querySelector('.stop-wait').click();
    await flush();
    expect(el.querySelector('.pending-note .typing-dots')).not.toBeNull();
  });
});
