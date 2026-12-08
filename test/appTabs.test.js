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
  deleteRequest: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, result } from '../src/lib/api.js';

const THREAD = {
  id: 'c1', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:05:00.000Z',
  title: '', preview: 'タブ確認用の会話',
};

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
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD }] }));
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

function tabs() {
  return [...el.querySelectorAll('.site-nav .nav-tabs button')];
}

function tab(label) {
  return tabs().find((b) => b.textContent.trim() === label);
}

async function mount() {
  app = createApp(App);
  app.mount(el);
  await flush();
}

describe('header tabs (翻訳 / 依頼)', () => {
  it('shows the two tabs inside the header with 翻訳 active on the default screen', async () => {
    await mount();
    expect(tabs().map((b) => b.textContent.trim())).toEqual(['翻訳', '依頼']);
    expect(tab('翻訳').classList.contains('active')).toBe(true);
    expect(tab('翻訳').getAttribute('aria-selected')).toBe('true');
    expect(tab('依頼').classList.contains('active')).toBe(false);
    expect(el.querySelector('.translate-input')).not.toBeNull();
    // The header order is: brand, (unread pill), refresh, tabs, logout.
    const nav = el.querySelector('.site-nav');
    const order = [...nav.querySelectorAll('.brand, .nav-refresh, .nav-tabs, .nav-logout')]
      .map((n) => (n.classList.contains('brand') ? 'brand'
        : n.classList.contains('nav-refresh') ? 'refresh'
        : n.classList.contains('nav-tabs') ? 'tabs' : 'logout'));
    expect(order).toEqual(['brand', 'tabs', 'logout']);
    // The old tab bar under the header and the per-screen entry
    // buttons are gone.
    expect(el.querySelector('.view-tabs')).toBeNull();
    expect(el.querySelector('.chat-actions')).toBeNull();
  });

  it('switches screens with the tabs and starts a new request from the list', async () => {
    await mount();

    tab('依頼').click();
    await flush();
    expect(el.querySelector('.req-title')?.textContent).toContain('タブ確認用の会話');
    expect(tab('依頼').classList.contains('active')).toBe(true);
    expect(tab('依頼').getAttribute('aria-selected')).toBe('true');

    el.querySelector('.new-request').click();
    await flush();
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい依頼');
    expect(el.querySelector('.composer textarea')).not.toBeNull();
    expect(tab('依頼').classList.contains('active')).toBe(true);

    tab('翻訳').click();
    await flush();
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(tab('翻訳').classList.contains('active')).toBe(true);
  });

  it('keeps the 依頼 tab active while a conversation is open, and it leads back to the list', async () => {
    await mount();
    tab('依頼').click();
    await flush();
    el.querySelector('.request-row').click();
    await flush();
    expect(el.textContent).toContain('返信です');
    expect(tab('依頼').classList.contains('active')).toBe(true);
    expect(tab('翻訳').classList.contains('active')).toBe(false);

    tab('依頼').click();
    await flush();
    expect(el.querySelector('.req-title')?.textContent).toContain('タブ確認用の会話');
  });

  it('logo returns to the 翻訳 tab from any screen', async () => {
    await mount();
    tab('依頼').click();
    await flush();
    el.querySelector('.brand').click();
    await flush();
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(tab('翻訳').classList.contains('active')).toBe(true);
  });

  it('a /ai/list deep link never shows the 翻訳 screen, even while the list is still loading', async () => {
    let release;
    listRequests.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve({ ok: true, requests: [{ ...THREAD }] });
    }));
    window.history.pushState(null, '', '/ai/list');
    app = createApp(App);
    app.mount(el);
    await flush();
    // The list is still loading: the 依頼 tab is active and the
    // translate panel is not shown.
    expect(tab('依頼').classList.contains('active')).toBe(true);
    expect(tab('翻訳').classList.contains('active')).toBe(false);
    expect(el.querySelector('.translate-input')).toBeNull();
    expect(window.location.pathname).toBe('/ai/list');
    release();
    await flush();
    expect(el.querySelector('.req-title')?.textContent).toContain('タブ確認用の会話');
    expect(tab('依頼').classList.contains('active')).toBe(true);
  });

  it('a /ai/new deep link shows the new request screen while the list is loading', async () => {
    listRequests.mockImplementation(() => new Promise(() => {}));
    window.history.pushState(null, '', '/ai/new/muse');
    app = createApp(App);
    app.mount(el);
    await flush();
    expect(el.querySelector('.translate-input')).toBeNull();
    expect(tab('依頼').classList.contains('active')).toBe(true);
  });

  it('header sign-out follows reader: quiet nav-logout button labelled ログアウト', async () => {
    await mount();
    const logout = el.querySelector('.site-nav .nav-logout');
    expect(logout).not.toBeNull();
    expect(logout.textContent).toContain('ログアウト');
    expect(el.textContent).not.toContain('サインアウト');
  });
});
