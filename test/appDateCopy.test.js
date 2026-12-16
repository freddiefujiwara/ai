// 会話に日付の区切りが出て、返信にコピーボタンが付くこと。全てダミーデータ。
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
const at = (d, h) => new Date(2026, 10, d, h, 0, 0).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 26, 12, 0, 0));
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
    requests: [{ id: 'c1', status: 'replied', round: 2, engine: 'Muse', created_at: at(24, 9), last_activity_at: at(26, 9), title: '', preview: '質問' }],
  }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'replied', round: 2, title: '', engine: 'Muse',
    messages: [
      { round: 1, direction: 'out', text: '質問', at: at(24, 9) },
      { round: 1, direction: 'in', text: '最初の返信', at: at(24, 10) },
      { round: 2, direction: 'out', text: '続き', at: at(26, 9) },
      { round: 2, direction: 'in', text: '二つ目の返信', at: at(26, 10) },
    ],
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('date separators and copy', () => {
  it('separates days and copies a reply', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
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
    expect([...el.querySelectorAll('.date-sep')].map((s) => s.textContent.trim())).toEqual(['2026/11/24(火)', '今日']);
    const copies = el.querySelectorAll('.copy-btn');
    expect(copies).toHaveLength(2);
    copies[1].click();
    await flush();
    expect(writeText).toHaveBeenCalledWith('二つ目の返信');
    expect(copies[1].textContent).toBe('コピーしました');
    await vi.advanceTimersByTimeAsync(1600);
    expect(copies[1].textContent).toBe('コピー');
  });
});
