// 会話URLのリロードでURLが一瞬翻訳画面に書き換わる不具合の回帰テスト。
// 深リンク ( /c1/instinct ) で起動したとき、openThread が IndexedDB の
// 保存分を読む await の間に、エンジン切り替えを拾った監視が途中状態
// (view がまだ翻訳画面) の URL (/translate/...) を書き込んでいた。
// 全てダミーデータ。IndexedDB 自体は jsdom に無いため localDb の
// 読み書きだけをメモリのモックに差し替える (純関数は本物を使う)。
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
  markRead: vi.fn().mockResolvedValue({ ok: true }),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(),
}));

vi.mock('../src/lib/localDb.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadLocalThread: vi.fn(async () => null),
    saveLocalThread: vi.fn(async () => {}),
    deleteLocalThread: vi.fn(async () => {}),
    clearLocalThreads: vi.fn(async () => {}),
  };
});

import App from '../src/App.vue';
import { listRequests, result } from '../src/lib/api.js';

const THREAD = {
  id: 'c1', engine: 'instinct', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:05.000Z',
  title: '', preview: '最初の質問',
};
const FIRST = [
  { round: 1, direction: 'out', text: '最初の質問', at: '2026-11-25T01:00:00.000Z' },
  { round: 1, direction: 'in', text: '最初の回答', at: '2026-11-25T01:00:05.000Z' },
];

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
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD }] }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('会話URL (深リンク) でのリロード', () => {
  it('取得の途中でも翻訳画面のURLを書き込まず、最後まで会話のURLのまま', async () => {
    window.history.pushState(null, '', '/ai/c1/instinct');
    const writes = [];
    const origReplace = window.history.replaceState.bind(window.history);
    const origPush = window.history.pushState.bind(window.history);
    vi.spyOn(window.history, 'replaceState').mockImplementation((s, t, u) => {
      writes.push(u);
      return origReplace(s, t, u);
    });
    vi.spyOn(window.history, 'pushState').mockImplementation((s, t, u) => {
      writes.push(u);
      return origPush(s, t, u);
    });
    let releaseResult;
    result.mockImplementation(() => new Promise((resolve) => { releaseResult = resolve; }));

    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();

    // サーバー応答を待っている間に、翻訳画面のURLが書き込まれないこと。
    expect(writes.filter((u) => typeof u === 'string' && u.includes('/translate/'))).toEqual([]);

    // 取得が返っても、URLは会話のまま。
    releaseResult({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'instinct', messages: FIRST });
    await flush();
    expect(window.location.pathname).toBe('/ai/c1/instinct');
    expect(writes.filter((u) => typeof u === 'string' && u.includes('/translate/'))).toEqual([]);
  });
});
