import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(),
  shareLogin: vi.fn(),
  issueShareLink: vi.fn(),
  ask: vi.fn(),
  answer: vi.fn(),
  result: vi.fn(),
  listRequests: vi.fn(),
  rename: vi.fn(),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, result } from '../src/lib/api.js';

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [] }));
  result.mockImplementation(async () => ({
    ok: true, id: 'c1', status: 'replied', round: 1, title: '',
    messages: [
      { round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' },
      { round: 1, direction: 'in', text: '返信です', at: '2026-11-25T01:05:00.000Z' },
    ],
  }));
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
}

describe('会話タブの入力フォームの配置', () => {
  it('puts the send button in its own row under the full-width textarea (like the 翻訳 tab)', async () => {
    await mount();
    await openNewRequest();
    await flush();

    const composer = el.querySelector('.composer');
    const textarea = composer.querySelector('textarea');
    // The textarea is the first (and only full-width) row of the form.
    expect(composer.firstElementChild).toBe(textarea);
    // The send button sits in a dedicated actions row below the textarea,
    // the same layout the 翻訳 tab uses with .translate-actions.
    const actions = textarea.nextElementSibling;
    expect(actions?.classList.contains('composer-actions')).toBe(true);
    const button = actions.querySelector('.primary-btn');
    expect(button?.textContent).toContain('送信');
    // The button is no longer a direct child of the form's first row.
    expect(button.parentElement).not.toBe(composer);
  });
});

// 新しい依頼は、依頼タブ (一覧) の「新しい依頼」ボタンから始める。
async function openNewRequest() {
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.trim() === '依頼').click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelector('.new-request').click();
}
