// 入力中の文は会話ごとに保持する (Slack と同じ)。別の会話・新しい依頼へ
// 移っても前の文は出ず、戻ると復元し、送信は送った会話の下書きだけ消す。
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
import { listRequests, answer, result } from '../src/lib/api.js';

const mk = (id, preview) => ({
  id, status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview,
});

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
  sessionStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [mk('c1', '質問A'), mk('c2', '質問B')] }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'replied', round: 1, title: '',
    messages: [
      { round: 1, direction: 'out', text: `質問-${id}`, at: '2026-11-25T01:00:00.000Z' },
      { round: 1, direction: 'in', text: `回答-${id}`, at: '2026-11-25T01:00:05.000Z' },
    ],
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function start() {
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
}

async function openRow(i) {
  if (!el.querySelector('.request-row')) { el.querySelector('.nav-menu')?.click(); await flush(); }
  el.querySelectorAll('.request-row')[i].click();
  await flush();
}

async function openNewRequest() {
  if (!el.querySelector('.new-request')) { el.querySelector('.nav-menu')?.click(); await flush(); }
  el.querySelector('.new-request').click();
  await flush();
}

const ta = () => el.querySelector('.composer textarea');
async function type(text) {
  ta().value = text;
  ta().dispatchEvent(new Event('input'));
  await flush();
}

describe('会話ごとの下書き', () => {
  it('別の会話・新しい依頼へ移ると空で、戻ると復元される', async () => {
    await start();
    await openRow(0);
    await type('Aの書きかけ');
    await openRow(1);
    expect(ta().value).toBe('');
    await type('Bの書きかけ');
    await openNewRequest();
    expect(ta().value).toBe('');
    await type('新規の書きかけ');
    await openRow(0);
    expect(ta().value).toBe('Aの書きかけ');
    await openRow(1);
    expect(ta().value).toBe('Bの書きかけ');
    await openNewRequest();
    expect(ta().value).toBe('新規の書きかけ');
  });

  it('送信は送った会話の下書きだけ消す', async () => {
    answer.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'replied', round: 2, answer: 'ok' }));
    await start();
    await openRow(1);
    await type('Bの書きかけ');
    await openRow(0);
    await type('Aを送る');
    el.querySelector('.composer .primary-btn').click();
    await flush();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(ta().value).toBe('');
    await openRow(1);
    expect(ta().value).toBe('Bの書きかけ');
  });

  it('送信中に別の会話へ移っても、移った先の下書きは消えない', async () => {
    let release;
    answer.mockImplementation(() => new Promise((r) => { release = r; }));
    await start();
    await openRow(1);
    await type('Bの書きかけ');
    await openRow(0);
    await type('Aを送る');
    el.querySelector('.composer .primary-btn').click();
    await flush();
    await openRow(1);
    expect(ta().value).toBe('Bの書きかけ');
    release({ ok: true, id: 'c1', status: 'replied', round: 2, answer: 'ok' });
    await flush();
    expect(ta().value).toBe('Bの書きかけ');
    await openRow(0);
    expect(ta().value).toBe('');
  });
});
