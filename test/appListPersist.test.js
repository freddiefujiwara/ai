// 一覧の永続化 (local-first PR3) のアプリ結合テスト。
// - 取得した一覧を端末 (IndexedDB) へ保存する
// - 起動直後は保存済みの一覧を読み込み表示なしで即表示し、
//   背景でサーバーと揃え直す
// - 一覧から削除した会話は保存分からも消す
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

const { localListStore } = vi.hoisted(() => ({ localListStore: { value: undefined } }));
vi.mock('../src/lib/localDb.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadLocalList: vi.fn(async () =>
      (Array.isArray(localListStore.value) ? localListStore.value.map((r) => ({ ...r })) : null)),
    saveLocalList: vi.fn(async (list) => { localListStore.value = list; }),
    clearLocalList: vi.fn(async () => { localListStore.value = undefined; }),
    loadLocalThread: vi.fn(async () => null),
    saveLocalThread: vi.fn(async () => {}),
    deleteLocalThread: vi.fn(async () => {}),
    clearLocalThreads: vi.fn(async () => {}),
  };
});

import App from '../src/App.vue';
import { listRequests, deleteRequest } from '../src/lib/api.js';
import { saveLocalList } from '../src/lib/localDb.js';

const SAVED = {
  id: 'c1', engine: 'Muse', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:05.000Z',
  title: '', preview: '保存されていた会話',
};
const FRESH = {
  id: 'c2', engine: 'Muse', status: 'replied', round: 1,
  created_at: '2026-11-26T01:00:00.000Z', last_activity_at: '2026-11-26T01:00:05.000Z',
  title: '', preview: 'サーバーから取り直した会話',
};

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

function mount() {
  app = createApp(App);
  app.mount(el);
}

async function openList() {
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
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
  localListStore.value = undefined;
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('起動直後の表示', () => {
  it('保存済みの一覧を読み込み表示なしで即表示し、背景で取り直す', async () => {
    localListStore.value = [{ ...SAVED }];
    let releaseList;
    listRequests.mockImplementation(() => new Promise((resolve) => { releaseList = resolve; }));

    mount();
    await flush();
    await openList();

    // サーバーの応答を待たずに、保存済みの一覧が出ている。
    expect(el.querySelector('.list-loading')).toBeNull();
    expect(el.textContent).toContain('保存されていた会話');
    // 背景では通常どおり取り直している。
    expect(listRequests).toHaveBeenCalled();

    // 取り直しが返るとサーバーの一覧で揃え直す。
    releaseList({ ok: true, requests: [{ ...FRESH }] });
    await flush();
    expect(el.textContent).toContain('サーバーから取り直した会話');
    expect(el.textContent).not.toContain('保存されていた会話');
  });

  it('保存分が無ければ従来どおり読み込み表示から始まる', async () => {
    let releaseList;
    listRequests.mockImplementation(() => new Promise((resolve) => { releaseList = resolve; }));

    mount();
    await flush();
    await openList();

    expect(el.querySelector('.list-loading')).not.toBeNull();
    releaseList({ ok: true, requests: [{ ...FRESH }] });
    await flush();
    expect(el.querySelector('.list-loading')).toBeNull();
    expect(el.textContent).toContain('サーバーから取り直した会話');
  });
});

describe('一覧の保存', () => {
  it('サーバーから取得した一覧を端末へ保存する (次回起動の即表示用)', async () => {
    listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...FRESH }] }));
    mount();
    await flush();

    expect(saveLocalList).toHaveBeenCalled();
    expect(localListStore.value).toHaveLength(1);
    expect(localListStore.value[0].id).toBe('c2');
    expect(localListStore.value[0].preview).toBe('サーバーから取り直した会話');
  });

  it('一覧から削除した会話は保存分からも消す', async () => {
    localListStore.value = [{ ...SAVED }];
    listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...SAVED }] }));
    deleteRequest.mockImplementation(async () => ({ ok: true }));
    mount();
    await flush();
    await openList();
    expect(localListStore.value.some((r) => r.id === 'c1')).toBe(true);

    const row = el.querySelector('.request-item');
    row.querySelector('.danger-btn').click();
    await flush();
    [...row.querySelectorAll('.delete-confirm-actions button')]
      .find((b) => b.textContent.includes('本当に削除')).click();
    await flush();

    expect(deleteRequest).toHaveBeenCalledWith('dummy', 'c1');
    expect(localListStore.value.some((r) => r.id === 'c1')).toBe(false);
  });
});
