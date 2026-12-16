// スレッド表示の永続化 (local-first PR2) のアプリ結合テスト。
// - 開いた会話の内容を端末 (IndexedDB) へ保存する
// - リロード直後 (メモリのキャッシュが空) でも保存済みの内容を
//   読み込み表示なしで即表示し、背景でサーバーと揃え直す
// - サーバーに無い会話・削除した会話は保存分も消す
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
import { listRequests, result, deleteRequest } from '../src/lib/api.js';
import { saveLocalThread, deleteLocalThread } from '../src/lib/localDb.js';

const THREAD = {
  id: 'c1', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:05.000Z',
  title: '', preview: '最初の質問',
};
const FIRST = [
  { round: 1, direction: 'out', text: '最初の質問', at: '2026-11-25T01:00:00.000Z' },
  { round: 1, direction: 'in', text: '最初の回答', at: '2026-11-25T01:00:05.000Z' },
];
const SECOND = [
  { round: 1, direction: 'out', text: '最初の質問', at: '2026-11-25T01:00:00.000Z' },
  { round: 1, direction: 'in', text: '最初の回答', at: '2026-11-25T01:00:05.000Z' },
  { round: 2, direction: 'in', text: '二通目の回答', at: '2026-11-25T01:05:00.000Z' },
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
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD }] }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mountAndOpen(resultImpl) {
  result.mockImplementation(resultImpl);
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelector('.request-row').click();
  await flush();
}

describe('会話を開いたときの保存', () => {
  it('取得した内容を端末へ保存する (リロード後の即表示用)', async () => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'Muse', messages: FIRST,
    }));
    expect(saveLocalThread).toHaveBeenCalled();
    const saved = localStore.get('c1');
    expect(saved).toBeTruthy();
    expect(saved.messages).toHaveLength(2);
    expect(saved.status).toBe('replied');
  });
});

describe('リロード直後 (メモリのキャッシュが空) の表示', () => {
  it('保存済みの内容を読み込み表示なしで即表示し、背景で取り直す', async () => {
    localStore.set('c1', { id: 'c1', messages: FIRST, status: 'replied', title: '', engine: 'Muse', savedAt: 1 });
    let releaseResult;
    await mountAndOpen(() => new Promise((resolve) => { releaseResult = resolve; }));

    // サーバーの応答を待たずに、保存済みの内容が出ている。
    expect(el.querySelector('.thread-loading')).toBeNull();
    expect(el.textContent).toContain('最初の質問');
    expect(el.textContent).toContain('最初の回答');
    // 背景では通常どおり取り直している (fast 読み出しではない)。
    expect(result).toHaveBeenCalledWith('dummy', 'c1', undefined);

    // 取り直しが返るとサーバーの内容で揃え直す。
    releaseResult({ ok: true, id: 'c1', status: 'replied', round: 2, title: '', engine: 'Muse', messages: SECOND });
    await flush();
    expect(el.textContent).toContain('二通目の回答');
  });

  it('保存分が無い会話は従来どおり読み込み表示から始まる', async () => {
    let releaseResult;
    await mountAndOpen(() => new Promise((resolve) => { releaseResult = resolve; }));
    expect(el.querySelector('.thread-loading')).not.toBeNull();
    releaseResult({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'Muse', messages: FIRST });
    await flush();
    expect(el.querySelector('.thread-loading')).toBeNull();
    expect(el.textContent).toContain('最初の質問');
  });
});

describe('保存分の掃除', () => {
  it('サーバーに無い会話 (request not found) は保存分も消す', async () => {
    localStore.set('c1', { id: 'c1', messages: FIRST, status: 'replied', title: '', engine: 'Muse', savedAt: 1 });
    await mountAndOpen(async () => { throw new Error('request not found'); });
    await flush();
    expect(deleteLocalThread).toHaveBeenCalledWith('c1');
    expect(localStore.has('c1')).toBe(false);
    expect(el.textContent).toContain('指定された会話が見つかりませんでした');
  });

  it('一覧から削除した会話は保存分も消す', async () => {
    localStore.set('c1', { id: 'c1', messages: FIRST, status: 'replied', title: '', engine: 'Muse', savedAt: 1 });
    deleteRequest.mockImplementation(async () => ({ ok: true }));
    result.mockImplementation(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'Muse', messages: FIRST,
    }));
    app = createApp(App);
    app.mount(el);
    await flush();
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();

    const row = el.querySelector('.request-item');
    row.querySelector('.danger-btn').click();
    await flush();
    [...row.querySelectorAll('.delete-confirm-actions button')]
      .find((b) => b.textContent.includes('本当に削除')).click();
    await flush();

    expect(deleteRequest).toHaveBeenCalledWith('dummy', 'c1');
    expect(deleteLocalThread).toHaveBeenCalledWith('c1');
    expect(localStore.has('c1')).toBe(false);
  });
});
