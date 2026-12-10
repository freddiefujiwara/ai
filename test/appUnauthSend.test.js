// 未ログイン・期限切れセッションで送信したように見えて届かない
// 事故の回帰テスト。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { ask, result, listRequests } from '../src/lib/api.js';

let app;
let el;
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

function setSession(expiresAt) {
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt }));
}

beforeEach(() => {
  vi.useFakeTimers();
  window.scrollTo = vi.fn();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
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

describe('未ログイン・期限切れでの送信', () => {
  it('未ログインでは入力欄が出ず、ログイン案内が出る', async () => {
    app = createApp(App);
    app.mount(el);
    await flush();
    expect(el.querySelector('.composer')).toBeNull();
    expect(el.textContent).toContain('Googleログインが必要です');
  });

  it('開いたまま期限を過ぎたら入力欄が止まり、送信しても仮IDの会話を作らない', async () => {
    setSession(new Date(Date.now() + 5_000).toISOString());
    ask.mockImplementation(async () => ({ ok: true, id: 'srv1', status: 'pending', round: 1, engine: 'Muse' }));
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    const ta = el.querySelector('.composer textarea');
    ta.value = '期限切れの依頼';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    // 期限を過ぎ、定期更新 (30秒) が回る。
    await vi.advanceTimersByTimeAsync(31_000);
    await flush();
    expect(el.querySelector('.composer textarea').disabled).toBe(true);
    expect(el.textContent).toContain('ログインの有効期限が切れています');
    el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(ask).not.toHaveBeenCalled();
    expect(window.location.pathname).not.toMatch(/local-/);
    expect(el.querySelector('.composer textarea').value).toBe('期限切れの依頼');
  });

  it('サーバーが認証拒否したら、送れたように見せずサインイン画面で知らせる', async () => {
    setSession('2999-01-01T00:00:00.000Z');
    ask.mockImplementation(async () => { throw new Error('unauthorized'); });
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    typeAndSubmit('届かない依頼');
    for (let i = 0; i < 6; i += 1) await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.composer')).toBeNull();
    expect(el.textContent).toContain('ログインの有効期限が切れました');
    expect(el.textContent).not.toContain('届かない依頼');
    expect(localStorage.getItem('ai:session:v1')).toBeNull();
  });
});
