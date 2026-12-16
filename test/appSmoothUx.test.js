import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  searchRequests: vi.fn(), rename: vi.fn(), markRead: vi.fn(),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, result } from '../src/lib/api.js';
import { buildTranslateRequest } from '../src/lib/translate.js';

let app;
let el;
const flush = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
};
const P1 = buildTranslateRequest('おはようございます。', { source: 'ja', target: 'en' });
const P2 = buildTranslateRequest('こんばんは。', { source: 'ja', target: 'en' });
const P3 = buildTranslateRequest('ありがとうございます。', { source: 'ja', target: 'en' });
const item = (id, preview, created) => ({
  id, status: 'replied', round: 1, created_at: created,
  last_activity_at: created, title: '', preview,
});
const ITEMS = [
  item('th2', P2, '2026-11-25T12:00:00.000Z'),
  item('th1', P1, '2026-11-24T12:00:00.000Z'),
];
const MESSAGES = {
  th1: [
    { round: 1, direction: 'out', text: P1, at: '2026-11-24T12:00:00.000Z' },
    { round: 1, direction: 'in', text: 'Good morning.', at: '2026-11-24T12:01:00.000Z' },
  ],
  th2: [
    { round: 1, direction: 'out', text: P2, at: '2026-11-25T12:00:00.000Z' },
    { round: 1, direction: 'in', text: 'Good evening.', at: '2026-11-25T12:01:00.000Z' },
  ],
  th3: [
    { round: 1, direction: 'out', text: P3, at: '2026-11-26T12:00:00.000Z' },
    { round: 1, direction: 'in', text: 'Thank you.', at: '2026-11-26T12:01:00.000Z' },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  window.history.pushState(null, '', '/');
  window.scrollTo = vi.fn();
  localStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  result.mockImplementation(async (token, id) => ({
    ok: true, id, status: 'replied', round: 1, title: '', messages: MESSAGES[id] || [],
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

function mockHistory(getItems) {
  listRequests.mockImplementation(async (token, opts) => (
    opts && opts.kind === 'translate'
      ? { ok: true, requests: getItems() }
      : { ok: true, requests: [] }
  ));
}

describe('smooth UX', () => {
  it('does not show the empty history note before the first load succeeds', async () => {
    let resolveHistory;
    listRequests.mockImplementation(async (token, opts) => {
      if (opts && opts.kind === 'translate') {
        return new Promise((resolve) => { resolveHistory = () => resolve({ ok: true, requests: [] }); });
      }
      return { ok: true, requests: [] };
    });
    await mount();
    expect(el.querySelector('.history-loading')).not.toBeNull();
    expect(el.querySelector('.translate-history').textContent).not.toContain('まだ翻訳履歴がありません');
    resolveHistory();
    await flush();
    expect(el.querySelector('.translate-history').textContent).toContain('まだ翻訳履歴がありません');
  });

  it('keeps known history rows when a reload returns empty or only the newest row', async () => {
    let items = ITEMS;
    mockHistory(() => items);
    await mount();
    expect(el.querySelectorAll('.translate-history-row')).toHaveLength(2);
    const tabs = [...el.querySelectorAll('.nav-tabs button')];
    items = [];
    tabs[1].click(); await flush();
    tabs[0].click(); await flush();
    expect(el.querySelectorAll('.translate-history-row')).toHaveLength(2);
    expect(el.querySelector('.translate-history').textContent).not.toContain('まだ翻訳履歴がありません');
    items = [item('th3', P3, '2026-11-26T12:00:00.000Z')];
    tabs[1].click(); await flush();
    tabs[0].click(); await flush();
    const rows = [...el.querySelectorAll('.translate-history-row')];
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('ありがとうございます。');
  });

  it('reserves the detected-language row before typing', async () => {
    mockHistory(() => []);
    await mount();
    const detected = el.querySelector('.translate-detected');
    expect(detected).not.toBeNull();
    expect(detected.classList.contains('is-empty')).toBe(true);
    const input = el.querySelector('.translate-input');
    input.value = 'こんにちは';
    input.dispatchEvent(new Event('input'));
    await flush();
    expect(el.querySelector('.translate-detected').textContent).toContain('検出：日本語');
    expect(el.querySelector('.translate-detected').classList.contains('is-empty')).toBe(false);
  });

  it('resets scroll on screen transitions and auto-grows the composer with a cap', async () => {
    mockHistory(() => []);
    await mount();
    window.scrollTo.mockClear();
    [...el.querySelectorAll('.nav-tabs button')][1].click();
    await flush();
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
    const ta = el.querySelector('.composer textarea');
    expect(ta).not.toBeNull();
    Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 160 });
    ta.value = '1行目\n2行目\n3行目\n4行目\n5行目';
    ta.dispatchEvent(new Event('input'));
    await flush();
    expect(ta.style.height).toBe('160px');
    Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 999 });
    ta.value += '\n6行目';
    ta.dispatchEvent(new Event('input'));
    await flush();
    expect(ta.style.height).toBe('200px');
    expect(ta.style.overflowY).toBe('auto');
  });
});
