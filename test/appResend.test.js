// 送信に失敗したら、理由と「再送」ボタンが出て、押すと同じ文を送り直せること。
// 全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { answer, result, listRequests } from '../src/lib/api.js';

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
      id: 'c1', status: 'replied', round: 1, engine: 'Muse',
      created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
      title: '', preview: '質問',
    }],
  }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'replied', round: 1, title: '', engine: 'Muse',
    messages: [{ round: 1, direction: 'out', text: '質問', at: '2026-11-25T01:00:00.000Z' }],
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('failed send', () => {
  it('auto-resends a transient failure in the background', async () => {
    // 1回目だけ失敗: バックオフ (2s) 後の自動再送で成功し、失敗表示は出ない。
    answer.mockRejectedValueOnce(new Error('HTTP 503'));
    answer.mockResolvedValueOnce({ ok: true, id: 'c1', status: 'pending', round: 2 });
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

    const ta = el.querySelector('.composer textarea');
    ta.value = '続きの質問';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 4; i += 1) await flush();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.send-failed')).toBeNull();
    // 文は出たまま、入力欄は空のまま。2秒後の自動再送で届く。
    const bubbles = [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');
    expect(bubbles).toContain('続きの質問');
    expect(el.querySelector('.composer textarea').value).toBe('');
    await vi.advanceTimersByTimeAsync(2000);
    for (let i = 0; i < 4; i += 1) await flush();
    expect(answer).toHaveBeenCalledTimes(2);
    expect(answer.mock.calls[1][2]).toBe('続きの質問');
    expect(el.querySelector('.send-failed')).toBeNull();
  });

  it('shows the reason and a 再送 button that sends the same text again', async () => {
    answer.mockRejectedValue(new Error('HTTP 503'));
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
    expect(el.querySelector('.send-failed')).toBeNull();

    const ta = el.querySelector('.composer textarea');
    ta.value = '続きの質問';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 4; i += 1) await flush();
    // 自動再送 (2s, 4s, 8s, 16s) がすべて失敗すると、失敗表示に変わる。
    for (const ms of [2000, 4000, 8000, 16000]) {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    }
    expect(answer).toHaveBeenCalledTimes(5);
    const box = el.querySelector('.send-failed');
    expect(box).not.toBeNull();
    expect(box.textContent).toContain('一時的');
    expect(el.querySelector('.composer textarea').value).toBe('続きの質問');

    // Empty the composer to prove 再送 uses the failed text, not the box.
    const ta2 = el.querySelector('.composer textarea');
    ta2.value = '';
    ta2.dispatchEvent(new Event('input', { bubbles: true }));
    answer.mockResolvedValue({ ok: true, id: 'c1', status: 'pending', round: 2 });
    el.querySelector('.send-retry').click();
    for (let i = 0; i < 4; i += 1) await flush();
    expect(answer).toHaveBeenCalledTimes(6);
    expect(answer.mock.calls[5][2]).toBe('続きの質問');
    expect(el.querySelector('.send-failed')).toBeNull();
  });
});
