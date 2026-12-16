// 会話画面の上の「名前を変更」「削除」ボタンをやめ、一覧の ⋯ メニューに
// 「名前を変更」を置いた。メニューから名前を変えられること。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { result, listRequests, rename } from '../src/lib/api.js';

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
    requests: ['c1', 'c2'].map((id) => ({
      id, status: 'replied', round: 1, engine: 'Muse',
      created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
      title: '', preview: `質問${id}`,
    })),
  }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'replied', round: 1, title: '', engine: 'Muse',
    messages: [{ round: 1, direction: 'out', text: `質問${id}`, at: '2026-11-25T01:00:00.000Z' }],
  }));
  rename.mockImplementation(async (_t, id, title) => ({ ok: true, id, title }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('rename from the row ⋯ menu', () => {
  it('the thread header has no 名前を変更/削除 buttons; the menu has both', async () => {
    app = createApp(App);
    app.mount(el);
    await flush();
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu').click();
    await flush();
    const labels = [...el.querySelectorAll('.row-menu')[0].querySelectorAll('button')].map((b) => b.textContent.trim());
    expect(labels).toEqual(['名前を変更', '削除']);

    el.querySelectorAll('.request-row')[1].click();
    await flush();
    expect(el.querySelector('.thread-actions')).toBeNull();
    expect(el.querySelector('.thread-head').textContent).not.toContain('名前を変更');

    // Menu on the other conversation: opens it and shows the name input.
    el.querySelector('.nav-menu').click();
    await flush();
    const first = el.querySelectorAll('.request-item')[0];
    first.querySelector('.row-menu button.ghost-btn').click();
    await flush();
    await flush();
    const input = el.querySelector('.thread-actions .title-input');
    expect(input).not.toBeNull();
    input.value = '新しい名前';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    await flush();
    expect(rename).toHaveBeenCalledWith('dummy', 'c1', '新しい名前');
    expect(el.querySelector('.thread-title').textContent).toBe('新しい名前');
  });
});
