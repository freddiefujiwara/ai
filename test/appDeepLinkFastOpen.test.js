// 会話URLのリロードで「翻訳画面が先に出て、10秒ほど経ってからスレッドが
// 表示される」不具合の回帰テスト。原因は起動時に一覧のサーバー取得
// (loadList) が終わるまで openThread が呼ばれず、初期画面 (翻訳) のまま
// 待っていたこと。深リンクでは端末の保存分から先に開き、一覧は背景で
// 取るよう直した。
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

const { localStore } = vi.hoisted(() => ({ localStore: new Map() }));
vi.mock('../src/lib/localDb.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadLocalThread: vi.fn(async (id) => localStore.get(id) || null),
    saveLocalThread: vi.fn(async (id, entry) => { localStore.set(id, { id, ...entry }); }),
    deleteLocalThread: vi.fn(async (id) => { localStore.delete(id); }),
    clearLocalThreads: vi.fn(async () => { localStore.clear(); }),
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
  localStore.clear();
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('会話URL (深リンク) でのリロードの即表示', () => {
  it('一覧の取得を待たず、端末の保存分を翻訳画面を挟まずに即表示する', async () => {
    localStore.set('c1', { id: 'c1', messages: FIRST, status: 'replied', title: '', engine: 'instinct', savedAt: 1 });
    window.history.pushState(null, '', '/ai/c1/instinct');
    // 一覧のサーバー取得が10秒かかる状況を、応答を保留する形で再現する。
    let releaseList;
    listRequests.mockImplementation(() => new Promise((resolve) => { releaseList = resolve; }));
    let releaseResult;
    result.mockImplementation(() => new Promise((resolve) => { releaseResult = resolve; }));

    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();

    // 一覧の応答を待っている間に、翻訳画面が出ていないこと。
    expect(el.querySelector('.translate-head')).toBeNull();
    // 保存済みの内容が読み込み表示なしで出ていること。
    const texts = [...el.querySelectorAll('.messages .bubble')].map((b) => b.textContent);
    expect(texts.join('\n')).toContain('最初の回答');
    expect(el.querySelector('.thread-loading')).toBeNull();

    // 一覧の取得も最後まで走り、表示は会話のまま。
    releaseList({ ok: true, requests: [{ ...THREAD }] });
    releaseResult({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'instinct', messages: FIRST });
    await flush();
    expect(listRequests).toHaveBeenCalled();
    expect(el.querySelector('.translate-head')).toBeNull();
    expect(window.location.pathname).toBe('/ai/c1/instinct');
  });

  it('端末に保存分が無い会話でも、翻訳画面ではなくスレッド画面の読み込み表示になる', async () => {
    window.history.pushState(null, '', '/ai/c1/instinct');
    listRequests.mockImplementation(() => new Promise(() => {}));
    result.mockImplementation(() => new Promise(() => {}));

    app = createApp(App);
    app.mount(el);
    await flush();
    await flush();

    expect(el.querySelector('.translate-head')).toBeNull();
    expect(el.querySelector('.thread-loading')).not.toBeNull();
  });
});
