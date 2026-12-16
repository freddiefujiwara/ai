// 固定レイアウト: 会話画面ではページ全体を動かさず、一覧とメッセージ欄だけが
// それぞれスクロールする。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), markRead: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { result, listRequests, markRead } from '../src/lib/api.js';

let app;
let el;
const flush = async () => { await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(0); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T00:10:00.000Z'));
  window.history.pushState(null, '', '/ai/a');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  document.documentElement.className = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockResolvedValue({ ok: true, requests: [] });
  markRead.mockResolvedValue({ ok: true });
  window.scrollTo = vi.fn();
  result.mockResolvedValue({
    ok: true, id: 'a', status: 'replied', round: 1, title: 'a', engine: 'instinct',
    messages: [
      { round: 1, direction: 'out', text: '依頼', at: '2026-12-10T00:00:00.000Z' },
      { round: 1, direction: 'in', text: '返信', at: '2026-12-10T00:01:00.000Z' },
    ],
  });
});
afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('fixed shell layout', () => {
  it('adds html.fixed-shell on the thread screen, drops it on 翻訳 and on unmount', async () => {
    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();
    expect(document.documentElement.classList.contains('fixed-shell')).toBe(true);
    const tabs = el.querySelectorAll('.nav-tabs button');
    tabs[0].click();
    await flush();
    expect(document.documentElement.classList.contains('fixed-shell')).toBe(false);
    tabs[1].click();
    await flush();
    await flush();
    expect(document.documentElement.classList.contains('fixed-shell')).toBe(true);
    app.unmount();
    app = null;
    expect(document.documentElement.classList.contains('fixed-shell')).toBe(false);
  });

  it('follows the visible viewport height (iOS keyboard) only while fixed', async () => {
    const listeners = {};
    window.visualViewport = {
      height: 500, offsetTop: 0,
      addEventListener: (t, f) => { listeners[t] = f; },
      removeEventListener() {},
    };
    try {
      app = createApp(App);
      app.mount(el);
      await flush();
      await flush();
      expect(document.documentElement.style.getPropertyValue('--app-h')).toBe('500px');
      window.visualViewport.height = 320;
      listeners.resize();
      expect(document.documentElement.style.getPropertyValue('--app-h')).toBe('320px');
    } finally {
      delete window.visualViewport;
    }
  });

  it('lands the message pane (not the window) on the latest message', async () => {
    const sets = [];
    const proto = Element.prototype;
    const orig = Object.getOwnPropertyDescriptor(proto, 'scrollTop');
    Object.defineProperty(proto, 'scrollTop', {
      configurable: true,
      get() { return 0; },
      set(v) { if (this.classList && this.classList.contains('messages')) sets.push(v); },
    });
    const origH = Object.getOwnPropertyDescriptor(proto, 'scrollHeight');
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get() { return 1234; } });
    try {
      app = createApp(App);
      app.mount(el);
      await flush();
      await flush();
      expect(sets.length).toBeGreaterThan(0);
      expect(sets.every((v) => v === 1234)).toBe(true);
    } finally {
      if (orig) Object.defineProperty(proto, 'scrollTop', orig);
      if (origH) Object.defineProperty(proto, 'scrollHeight', origH);
      else delete proto.scrollHeight;
    }
  });
});

describe('fixed shell css', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/style.css'), 'utf-8');
  const block = css.slice(css.indexOf('固定レイアウト (会話画面)'));

  it('locks the page and gives the sidebar and message pane their own scroll', () => {
    expect(block).toMatch(/html\.fixed-shell,\s*html\.fixed-shell body\s*{[^}]*overflow:\s*hidden/);
    expect(block).toMatch(/html\.fixed-shell #app\s*{[^}]*height:\s*var\(--app-h, 100dvh\)/);
    expect(block).toMatch(/\.req-sidebar\s*{[^}]*overflow-y:\s*auto/);
    expect(block).toMatch(/\.thread-screen > \.messages\s*{[^}]*overflow-y:\s*auto/);
  });

  it('does not touch colors', () => {
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(block).not.toMatch(/\bbackground(-color)?:/);
  });
});
