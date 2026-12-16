// 未ログイン・期限切れセッションで送信したように見えて届かない
// 事故の回帰テスト。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { ask, result, listRequests, shareLogin } from '../src/lib/api.js';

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

describe('server-confirmed send readiness (dummy sessions only)', () => {
  it('does not accept a new send while a saved session is being checked', async () => {
    setSession('2999-01-01T00:00:00.000Z');
    let confirmList;
    const checking = new Promise((resolve) => { confirmList = resolve; });
    listRequests.mockReturnValue(checking);
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    typeAndSubmit('まだ送らない下書き');
    await flush();
    expect(ask).not.toHaveBeenCalled();
    expect(window.location.pathname).not.toMatch(/local-/);
    expect(el.querySelector('.composer .primary-btn').disabled).toBe(true);
    expect(el.querySelector('.composer textarea').value).toBe('まだ送らない下書き');
    confirmList({ ok: true, requests: [] });
    await flush();
    expect(el.querySelector('.composer .primary-btn').disabled).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('does not create a temporary conversation when the session cannot be confirmed', async () => {
    setSession(null);
    listRequests.mockRejectedValue(new TypeError('Failed to fetch'));
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    typeAndSubmit('通信確認を待つ下書き');
    await flush();
    expect(ask).not.toHaveBeenCalled();
    expect(window.location.pathname).not.toMatch(/local-/);
    expect(el.querySelector('.composer textarea').value).toBe('通信確認を待つ下書き');
    expect(el.textContent).toContain('ログイン状態を確認できませんでした');
    expect(localStorage.getItem('ai:session:v1')).not.toBeNull();
    listRequests.mockResolvedValue({ ok: true, requests: [] });
    el.querySelector('.session-check-retry').click();
    await flush();
    expect(el.querySelector('.composer .primary-btn').disabled).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('rechecks the actual time on submit even if the UI timer did not run', async () => {
    setSession(new Date(Date.now() + 5_000).toISOString());
    ask.mockResolvedValue({ ok: true, id: 'unexpected', status: 'pending' });
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    vi.setSystemTime(Date.now() + 6_000);
    typeAndSubmit('端末復帰直後の下書き');
    await flush();
    expect(ask).not.toHaveBeenCalled();
    expect(window.location.pathname).not.toMatch(/local-/);
    expect(el.querySelector('.composer textarea').value).toBe('端末復帰直後の下書き');
  });

  it('restores a rejected new send to the new-request draft after signing in again', async () => {
    setSession('2999-01-01T00:00:00.000Z');
    ask.mockRejectedValue(new Error('unauthorized'));
    shareLogin.mockResolvedValue({ ok: true, sessionToken: 'fresh-dummy', expiresAt: '2999-01-01T00:00:00.000Z' });
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    typeAndSubmit('再ログイン後の下書き');
    await flush();
    expect(el.querySelector('.composer')).toBeNull();
    expect(window.location.pathname).not.toMatch(/local-/);
    window.history.replaceState(null, '', window.location.pathname + '#share=dummy-link');
    window.dispatchEvent(new Event('hashchange'));
    await flush();
    expect(el.querySelector('.composer textarea').value).toBe('再ログイン後の下書き');
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
