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

describe('header tabs (翻訳 / 一覧 / 会話)', () => {
  it('shows the three tabs inside the header with 翻訳 active on the default screen', async () => {
    await mount();
    expect(tabs().map((b) => b.textContent.trim())).toEqual(['翻訳', '一覧', '会話']);
    expect(tab('翻訳').classList.contains('active')).toBe(true);
    expect(tab('翻訳').getAttribute('aria-selected')).toBe('true');
    expect(tab('一覧').classList.contains('active')).toBe(false);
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

  it('switches screens with the tabs and moves the active state', async () => {
    await mount();

    tab('一覧').click();
    await flush();
    expect(el.querySelector('.req-title')?.textContent).toContain('タブ確認用の会話');
    expect(tab('一覧').classList.contains('active')).toBe(true);
    expect(tab('一覧').getAttribute('aria-selected')).toBe('true');

    tab('会話').click();
    await flush();
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい会話');
    expect(el.querySelector('.composer textarea')).not.toBeNull();
    expect(tab('会話').classList.contains('active')).toBe(true);

    tab('翻訳').click();
    await flush();
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(tab('翻訳').classList.contains('active')).toBe(true);
  });

  it('keeps the 会話 tab active while a conversation is open', async () => {
    await mount();
    tab('一覧').click();
    await flush();
    el.querySelector('.request-row').click();
    await flush();
    expect(el.textContent).toContain('返信です');
    expect(tab('会話').classList.contains('active')).toBe(true);
    expect(tab('一覧').classList.contains('active')).toBe(false);
  });

  it('logo returns to the 翻訳 tab from any screen', async () => {
    await mount();
    tab('一覧').click();
    await flush();
    el.querySelector('.brand').click();
    await flush();
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(tab('翻訳').classList.contains('active')).toBe(true);
  });

  it('header sign-out follows reader: quiet nav-logout button labelled ログアウト', async () => {
    await mount();
    const logout = el.querySelector('.site-nav .nav-logout');
    expect(logout).not.toBeNull();
    expect(logout.textContent).toContain('ログアウト');
    expect(el.textContent).not.toContain('サインアウト');
  });
});
