// 返信待ちの表示 (送信済み / 返信待ち n分 / 返信あり / 失敗) が
// 一覧のカードと会話画面で同じになること。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { answer, result, listRequests } from '../src/lib/api.js';

const NOW = new Date('2026-12-10T00:10:00.000Z');
const mk = (id, status, last) => ({
  id, status, round: 1, engine: 'Muse',
  created_at: '2026-12-10T00:00:00.000Z', last_activity_at: last, title: id, preview: id,
});

let app;
let el;
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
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
    requests: [
      mk('a', 'pending', '2026-12-10T00:09:40.000Z'),
      mk('b', 'pending', '2026-12-10T00:07:00.000Z'),
      mk('c', 'replied', '2026-12-10T00:00:00.000Z'),
    ],
  }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'pending', round: 1, title: id, engine: 'Muse',
    messages: [{ round: 1, direction: 'out', text: '依頼', at: '2026-12-10T00:07:00.000Z' }],
  }));
  answer.mockRejectedValue(new Error('boom'));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mount() {
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
}

const chips = () => [...el.querySelectorAll('.request-row .status-chip')].map((c) => c.textContent.trim());

describe('wait status', () => {
  it('list cards show 送信済み / 返信待ち n分 / 返信あり and tick with time', async () => {
    await mount();
    expect(chips()).toEqual(['送信済み', '返信待ち 3分', '返信あり']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chips().slice(0, 2)).toEqual(['返信待ち 1分', '返信待ち 4分']);
  });

  it('the thread header shows the same chip as the list card', async () => {
    await mount();
    el.querySelectorAll('.request-row')[1].click();
    await flush();
    expect(el.querySelector('.thread-status').textContent.trim()).toBe('返信待ち 3分');
  });

  it('a failed send shows 失敗 in the thread and in the list', async () => {
    result.mockImplementation(async (_t, id) => ({
      ok: true, id, status: 'replied', round: 1, title: id, engine: 'Muse',
      messages: [{ round: 1, direction: 'out', text: '依頼', at: '2026-12-10T00:00:00.000Z' }],
    }));
    await mount();
    el.querySelectorAll('.request-row')[2].click();
    await flush();
    expect(el.querySelector('.thread-status').textContent.trim()).toBe('返信あり');
    const ta = el.querySelector('.composer textarea');
    ta.value = '続き';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 4; i += 1) await flush();
    // 自動再送 (2s, 4s, 8s, 16s) がすべて失敗すると「失敗」になる。
    for (const ms of [2000, 4000, 8000, 16000]) {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    }
    expect(el.querySelector('.thread-status').textContent.trim()).toBe('失敗');
    expect(el.querySelector('.thread-status').classList.contains('failed')).toBe(true);
  });
});
