// local-first 送信 (未送信キュー) のアプリ結合テスト。
// - 新規会話は応答を待たず仮IDの会話画面へ進み、応答で本物のIDへ付け替わる
// - 仮IDの会話への続きは、ask 完了後に本物のIDで送られる
// 全てダミーデータ。IndexedDB は jsdom に無いため永続化は対象外
// (メモリ上のキューだけで動く経路を検証する)。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { ask, answer, result, listRequests } from '../src/lib/api.js';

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
  listRequests.mockImplementation(async () => ({ ok: true, requests: [] }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'pending', round: 1, title: '', engine: 'Muse',
    messages: [],
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function openNewRequest() {
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.trim() === '依頼').click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelector('.new-request').click();
  await flush();
}

function typeAndSubmit(text) {
  const ta = el.querySelector('.composer textarea');
  ta.value = text;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

const bubbles = () => [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');

describe('local-first 送信', () => {
  it('新しい会話は応答を待たず仮IDの会話画面へ進み、応答で本物のIDへ付け替わる', async () => {
    let resolveAsk;
    ask.mockImplementation(() => new Promise((res) => { resolveAsk = res; }));
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    typeAndSubmit('最初の質問');
    await flush();
    // 応答を待たずに会話画面 (仮ID) へ進み、文は出ている。
    expect(window.location.pathname).toMatch(/^\/ai\/local-/);
    expect(bubbles()).toContain('最初の質問');
    expect(el.querySelector('.composer textarea').value).toBe('');
    // 応答が返ると、URL・画面が本物のIDへ付け替わる。
    result.mockImplementation(async (_t, id) => ({
      ok: true, id, status: 'pending', round: 1, title: '', engine: 'Muse',
      messages: [{ round: 1, direction: 'out', text: '最初の質問', at: '2026-12-10T01:00:00.000Z' }],
    }));
    resolveAsk({ ok: true, id: 'srv1', status: 'pending', round: 1, engine: 'Muse' });
    for (let i = 0; i < 6; i += 1) await flush();
    expect(window.location.pathname).toBe('/ai/srv1/muse');
    expect(bubbles()).toContain('最初の質問');
    expect(el.textContent).not.toContain('local-');
  });

  it('仮IDの会話への続きは、ask 完了後に本物のIDで送られる', async () => {
    let resolveAsk;
    ask.mockImplementation(() => new Promise((res) => { resolveAsk = res; }));
    answer.mockImplementation(async () => ({ ok: true, id: 'srv1', status: 'pending', round: 2 }));
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    typeAndSubmit('最初の質問');
    await flush();
    // ask がまだ返らないうちに、続きを送る。
    typeAndSubmit('2通目');
    await flush();
    expect(bubbles()).toContain('2通目');
    expect(answer).not.toHaveBeenCalled();
    // ask が返ると、続きは本物のIDで送られる。
    resolveAsk({ ok: true, id: 'srv1', status: 'pending', round: 1, engine: 'Muse' });
    for (let i = 0; i < 8; i += 1) await flush();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0][1]).toBe('srv1');
    expect(answer.mock.calls[0][2]).toBe('2通目');
    expect(window.location.pathname).toBe('/ai/srv1/muse');
  });

  it('ask の応答に回答が含まれるときは、その場で往復がそろう', async () => {
    ask.mockImplementation(async () => ({
      ok: true, id: 'srv9', status: 'replied', engine: 'Muse', answer: '即答です',
    }));
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    typeAndSubmit('質問');
    for (let i = 0; i < 6; i += 1) await flush();
    expect(window.location.pathname).toBe('/ai/srv9/muse');
    expect(bubbles()).toContain('質問');
    expect(bubbles()).toContain('即答です');
  });
});
