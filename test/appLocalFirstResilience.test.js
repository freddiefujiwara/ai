// local-first (端末への保存) まわりの、これまで結合テストで押さえていなかった経路。
// - リロードを挟んだ未送信キューの復元と再送 (ask / answer)
// - 送信失敗のたびにキューの状態が永続化され、諦めたら空になること
// - IndexedDB が全面的に使えないときも、従来どおり動くこと
// - サーバーが落ちている (オフライン) ときも、保存済みの一覧・会話が残ること
// - 認証切れ・ログアウトで保存分が消えること
// 全てダミーデータ。localDb の読み書きだけをメモリのモックに差し替える
// (IndexedDB 本体は localDbIndexedDb.test.js で検証している)。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), markRead: vi.fn().mockResolvedValue({ ok: true }),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

const db = vi.hoisted(() => ({
  broken: false,
  outbox: [],
  list: null,
  threads: new Map(),
}));

vi.mock('../src/lib/localDb.js', async (importOriginal) => {
  const actual = await importOriginal();
  const guard = (fn) => async (...args) => {
    if (db.broken) throw new Error('indexeddb_unavailable');
    return fn(...args);
  };
  return {
    ...actual,
    loadOutbox: vi.fn(guard(async () => db.outbox.map(actual.saneOutboxEntry).filter(Boolean))),
    saveOutbox: vi.fn(guard(async (entries) => { db.outbox = JSON.parse(JSON.stringify(entries)); })),
    loadLocalList: vi.fn(guard(async () => actual.saneListSnapshot(db.list))),
    saveLocalList: vi.fn(guard(async (list) => { db.list = JSON.parse(JSON.stringify(list)); })),
    clearLocalList: vi.fn(guard(async () => { db.list = null; })),
    loadLocalThread: vi.fn(guard(async (id) => db.threads.get(id) || null)),
    saveLocalThread: vi.fn(guard(async (id, entry) => { db.threads.set(id, { id, ...entry }); })),
    deleteLocalThread: vi.fn(guard(async (id) => { db.threads.delete(id); })),
    clearLocalThreads: vi.fn(guard(async () => { db.threads.clear(); })),
  };
});

import App from '../src/App.vue';
import {
  ask, answer, result, listRequests,
} from '../src/lib/api.js';
import {
  saveOutbox, clearLocalThreads, clearLocalList, loadLocalList, loadOutbox,
} from '../src/lib/localDb.js';

const ROW = {
  id: 'c1', engine: 'Muse', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:05.000Z',
  title: '', preview: '保存済みの質問',
};
const MSGS = [
  { round: 1, direction: 'out', text: '保存済みの質問', at: '2026-11-25T01:00:00.000Z' },
  { round: 1, direction: 'in', text: '保存済みの回答', at: '2026-11-25T01:00:05.000Z' },
];

let app;
let el;
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}
async function flushMany(n = 4) {
  for (let i = 0; i < n; i += 1) await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  window.scrollTo = vi.fn();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  db.broken = false;
  db.outbox = [];
  db.list = null;
  db.threads = new Map();
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...ROW }] }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'replied', round: 1, title: '', engine: 'Muse', messages: MSGS,
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

function mount() {
  app = createApp(App);
  app.mount(el);
}

async function openListTab() {
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
}

function typeAndSubmit(text) {
  const ta = el.querySelector('.composer textarea');
  ta.value = text;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

const lastSaved = () => saveOutbox.mock.calls[saveOutbox.mock.calls.length - 1]?.[0];

describe('リロードを挟んだ未送信キューの復元', () => {
  it('前回送れなかった answer を、起動時に読み出して送り直し、送れたらキューを空にする', async () => {
    db.outbox = [{ key: 'k1', kind: 'answer', id: 'c1', engine: 'Muse', text: '未送信の続き', round: 2, attempts: 2, nextAt: 0, createdAt: 1000 }];
    answer.mockResolvedValue({ ok: true, id: 'c1', status: 'pending', round: 2 });
    mount();
    await flushMany();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0][1]).toBe('c1');
    expect(answer.mock.calls[0][2]).toBe('未送信の続き');
    expect(lastSaved()).toEqual([]);
    expect(db.outbox).toEqual([]);
  });

  it('does not flush a persisted job until the saved session is confirmed by the server', async () => {
    db.outbox = [{ key: 'paused', kind: 'answer', id: 'c1', engine: 'Muse', text: '保留中', round: 2, createdAt: 1 }];
    let confirmList;
    listRequests.mockReturnValue(new Promise((resolve) => { confirmList = resolve; }));
    answer.mockResolvedValue({ ok: true, id: 'c1', status: 'pending', round: 2 });
    window.history.pushState(null, '', '/ai/c1/muse');
    mount();
    await flushMany();
    expect(loadOutbox).toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(db.outbox).toHaveLength(1);
    expect(el.querySelector('.bubble.out.send-pending').textContent).toContain('保留中');
    confirmList({ ok: true, requests: [{ ...ROW }] });
    await flushMany();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(db.outbox).toEqual([]);
  });

  it('前回の ask (仮ID) は、起動時に一覧へ仮会話として出し、送れたら本物のIDへ付け替える', async () => {
    db.outbox = [{ key: 'k2', kind: 'ask', tempId: 'local-abc-0001', engine: 'Muse', text: '新しい相談', round: 1, attempts: 0, nextAt: 0, createdAt: 1000 }];
    let serverRows = [];
    listRequests.mockImplementation(async () => ({ ok: true, requests: serverRows }));
    let resolveAsk;
    ask.mockImplementation(() => new Promise((res) => { resolveAsk = res; }));
    mount();
    await flushMany();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][1]).toBe('新しい相談');
    await openListTab();
    expect(el.textContent).toContain('新しい相談');
    expect(el.querySelectorAll('.request-row')).toHaveLength(1);

    serverRows = [{ ...ROW, id: 'real-1', status: 'pending', preview: '新しい相談' }];
    resolveAsk({ ok: true, id: 'real-1', status: 'pending', round: 1 });
    await flushMany();
    await vi.advanceTimersByTimeAsync(60_000);
    await flushMany();
    expect(db.outbox).toEqual([]);
    // (サーバーの一覧にも本物のIDで載るようになる)
    expect(el.querySelectorAll('.request-row')).toHaveLength(1);
  });

  it('待ち時間 (nextAt) が先のエントリは、その時刻が来るまで送らない', async () => {
    db.outbox = [{ key: 'k1', kind: 'answer', id: 'c1', engine: 'Muse', text: '待ち', round: 2, attempts: 1, nextAt: Date.now() + 60_000, createdAt: 1000 }];
    answer.mockResolvedValue({ ok: true, id: 'c1', status: 'pending', round: 2 });
    mount();
    await flushMany();
    expect(answer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    await flushMany();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(db.outbox).toEqual([]);
  });

  it('保存されたキューに壊れた項目があっても、正常な項目だけ送って起動できる', async () => {
    db.outbox = [null, { key: 'bad' }, { key: 'k1', kind: 'answer', id: 'c1', engine: 'Muse', text: '正常', round: 2, attempts: 0, nextAt: 0, createdAt: 1 }];
    answer.mockResolvedValue({ ok: true, id: 'c1', status: 'pending', round: 2 });
    mount();
    await flushMany();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0][2]).toBe('正常');
  });
});

describe('送信失敗とキューの永続化', () => {
  async function sendFromThread(text) {
    mount();
    await flush();
    await openListTab();
    el.querySelector('.request-row').click();
    await flushMany();
    typeAndSubmit(text);
    await flushMany();
  }

  it('失敗のたびに試行回数が保存され、リロードしても続きから再送できる', async () => {
    answer.mockRejectedValue(new Error('HTTP 503'));
    await sendFromThread('続きの質問');
    expect(answer).toHaveBeenCalledTimes(1);
    // 1回目の失敗: 試行1回・次回時刻つきで保存されている。
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]).toMatchObject({ kind: 'answer', id: 'c1', text: '続きの質問', attempts: 1 });
    expect(db.outbox[0].nextAt).toBeGreaterThan(Date.now());
    expect(db.outbox[0].lastError).toContain('503');
    await vi.advanceTimersByTimeAsync(2000);
    await flushMany();
    expect(db.outbox[0].attempts).toBe(2);
    expect(db.outbox[0].nextAt).toBeGreaterThanOrEqual(Date.now() + 3000);
  });

  it('5回失敗して諦めたら、キューは空で保存される (再起動のたびに再送されない)', async () => {
    answer.mockRejectedValue(new Error('HTTP 503'));
    await sendFromThread('続きの質問');
    for (const ms of [2000, 4000, 8000, 16000]) {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    }
    expect(answer).toHaveBeenCalledTimes(5);
    expect(el.querySelector('.send-failed')).not.toBeNull();
    expect(lastSaved()).toEqual([]);
    expect(db.outbox).toEqual([]);
  });

  it('文が長すぎるエラーは再送せず、すぐ失敗表示にしてキューから外す', async () => {
    answer.mockRejectedValue(new Error('message too long'));
    await sendFromThread('とても長い文');
    expect(answer).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.send-failed')).not.toBeNull();
    expect(db.outbox).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    await flushMany();
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it('送信が通ればキューは空で保存される', async () => {
    answer.mockResolvedValue({ ok: true, id: 'c1', status: 'pending', round: 2 });
    await sendFromThread('続きの質問');
    expect(answer).toHaveBeenCalledTimes(1);
    expect(db.outbox).toEqual([]);
  });
});

describe('IndexedDB が全面的に使えない環境', () => {
  it('一覧は従来どおりサーバーから取り、読み込み・保存の失敗で画面が壊れない', async () => {
    db.broken = true;
    mount();
    await flushMany();
    await openListTab();
    expect(listRequests).toHaveBeenCalled();
    expect(el.querySelectorAll('.request-row')).toHaveLength(1);
    expect(el.textContent).toContain('保存済みの質問');
  });

  it('会話URLのリロードは、保存分が無いときと同じ通常の取得で表示できる', async () => {
    db.broken = true;
    window.history.pushState(null, '', '/ai/c1/muse');
    mount();
    await flushMany();
    expect([...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n')).toContain('保存済みの回答');
    expect(el.querySelector('.thread-loading')).toBeNull();
  });

  it('送信はメモリ上のキューだけで完了する (保存に失敗しても送れる)', async () => {
    db.broken = true;
    answer.mockResolvedValue({ ok: true, id: 'c1', status: 'pending', round: 2 });
    mount();
    await flush();
    await openListTab();
    el.querySelector('.request-row').click();
    await flushMany();
    typeAndSubmit('続きの質問');
    await flushMany();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0][2]).toBe('続きの質問');
    expect(el.querySelector('.send-failed')).toBeNull();
  });

  it('保存に失敗しても、自動再送はメモリ上のキューで続く', async () => {
    db.broken = true;
    answer.mockRejectedValueOnce(new Error('HTTP 503'));
    answer.mockResolvedValueOnce({ ok: true, id: 'c1', status: 'pending', round: 2 });
    mount();
    await flush();
    await openListTab();
    el.querySelector('.request-row').click();
    await flushMany();
    typeAndSubmit('続きの質問');
    await flushMany();
    await vi.advanceTimersByTimeAsync(2000);
    await flushMany();
    expect(answer).toHaveBeenCalledTimes(2);
    expect(el.querySelector('.send-failed')).toBeNull();
  });
});

describe('サーバーに届かない (オフライン) とき', () => {
  it('保存済みの一覧が先に出て、取得が失敗しても消えない', async () => {
    db.list = [{ ...ROW }];
    listRequests.mockImplementation(async () => { throw new Error('Failed to fetch'); });
    mount();
    await flushMany();
    await openListTab();
    expect(el.querySelectorAll('.request-row')).toHaveLength(1);
    expect(el.textContent).toContain('保存済みの質問');
  });

  it('会話URLのリロードで、保存済みの会話が出たままサーバー取得の失敗を迎えても消えない', async () => {
    db.threads.set('c1', { id: 'c1', messages: MSGS, status: 'replied', title: '', engine: 'Muse', savedAt: 1 });
    window.history.pushState(null, '', '/ai/c1/muse');
    listRequests.mockImplementation(async () => { throw new Error('Failed to fetch'); });
    result.mockImplementation(async () => { throw new Error('Failed to fetch'); });
    mount();
    await flushMany();
    const texts = [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');
    expect(texts).toContain('保存済みの回答');
    expect(el.querySelector('.thread-loading')).toBeNull();
  });

  it('オフラインで送った文は消えず、復帰後の自動再送で届く', async () => {
    answer.mockRejectedValueOnce(new Error('Failed to fetch'));
    answer.mockRejectedValueOnce(new Error('Failed to fetch'));
    answer.mockResolvedValueOnce({ ok: true, id: 'c1', status: 'pending', round: 2 });
    mount();
    await flush();
    await openListTab();
    el.querySelector('.request-row').click();
    await flushMany();
    typeAndSubmit('オフライン中の質問');
    await flushMany();
    expect([...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n')).toContain('オフライン中の質問');
    expect(db.outbox).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    await flushMany();
    await vi.advanceTimersByTimeAsync(4000);
    await flushMany();
    expect(answer).toHaveBeenCalledTimes(3);
    expect(db.outbox).toEqual([]);
    expect(el.querySelector('.send-failed')).toBeNull();
  });
});

describe('認証切れ・ログアウトでの保存分の扱い', () => {
  it('認証切れ (unauthorized) になったら、端末の会話と一覧の保存分を消す', async () => {
    db.list = [{ ...ROW }];
    db.threads.set('c1', { id: 'c1', messages: MSGS, status: 'replied', title: '', engine: 'Muse', savedAt: 1 });
    listRequests.mockImplementation(async () => { throw new Error('unauthorized'); });
    mount();
    await flushMany();
    expect(clearLocalThreads).toHaveBeenCalled();
    expect(clearLocalList).toHaveBeenCalled();
    expect(db.threads.size).toBe(0);
    expect(db.list).toBeNull();
    expect(localStorage.getItem('ai:session:v1')).toBeNull();
  });

  it('保存分の消去に失敗しても、ログアウト自体は完了する', async () => {
    db.broken = true;
    listRequests.mockImplementation(async () => { throw new Error('unauthorized'); });
    mount();
    await flushMany();
    expect(localStorage.getItem('ai:session:v1')).toBeNull();
  });
});

describe('保存の読み書きの呼び出し', () => {
  it('起動時に一覧とキューの保存分を読む', async () => {
    mount();
    await flushMany();
    expect(loadLocalList).toHaveBeenCalled();
    expect(loadOutbox).toHaveBeenCalled();
  });
});
