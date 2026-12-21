// localDb.js の IndexedDB 読み書き部分を、本物の IndexedDB の振る舞い
// (fake-indexeddb) で確かめるテスト。
// 既存の localDb.test.js は純関数だけ、アプリ結合テストは localDb 自体を
// メモリのモックに差し替えているので、open / トランザクション / 世代管理 /
// 破損データ / 接続の扱いは今までどこからも検証されていなかった。
// 全てダミーデータ。
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  openLocalDb, closeLocalDb, localDbName,
  getLocalMeta, setLocalMeta,
  OUTBOX_KEY, loadOutbox, saveOutbox,
  LOCAL_THREADS_MAX, loadLocalThread, saveLocalThread, deleteLocalThread, clearLocalThreads,
  loadLocalGroup, saveLocalGroup,
  LIST_KEY, loadLocalList, saveLocalList, clearLocalList,
  newTempId,
  loadPendingDeletes, savePendingDeletes,
} from '../src/lib/localDb.js';

const MSGS = [
  { round: 1, direction: 'out', text: '質問', at: '2026-11-25T01:00:00.000Z' },
  { round: 1, direction: 'in', text: '回答', at: '2026-11-25T01:00:05.000Z' },
];

const listRow = (id, extra = {}) => ({
  id, status: 'replied', round: 1, engine: 'Muse',
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:05.000Z',
  title: '', preview: '質問', ...extra,
});

// 生の IndexedDB へ直接書く (壊れたデータ・古い版のデータを作る用)。
async function rawPut(storeName, value, env) {
  const db = await openLocalDb(env);
  await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

beforeEach(() => {
  closeLocalDb();
  globalThis.indexedDB = new IDBFactory(); // テストごとに空の DB
});

afterEach(() => {
  closeLocalDb();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('openLocalDb', () => {
  it('初回に threads と meta の2ストアを作る', async () => {
    const db = await openLocalDb();
    expect([...db.objectStoreNames].sort()).toEqual(['meta', 'threads']);
    expect(db.name).toBe('ai:db:v1');
    expect(db.version).toBe(1);
  });

  it('同時に何度呼んでも接続は1つ (同じ Promise を共有)', async () => {
    const [a, b] = await Promise.all([openLocalDb(), openLocalDb()]);
    expect(a).toBe(b);
  });

  it('本番とステージングは別の DB (保存分が混ざらない)', async () => {
    const staging = { VITE_STAGING: '1' };
    expect(localDbName(staging)).toBe('ai:db:v1:staging');
    await setLocalMeta('k', 'prod');
    closeLocalDb();
    expect(await getLocalMeta('k', staging)).toBeUndefined();
    await setLocalMeta('k', 'stg', staging);
    closeLocalDb();
    expect(await getLocalMeta('k')).toBe('prod');
  });

  it('接続を閉じて開き直しても保存分が残る (リロード相当)', async () => {
    await saveLocalThread('c1', { messages: MSGS, status: 'replied', title: 't', engine: 'Muse' });
    await saveOutbox([{ key: 'k1', kind: 'answer', id: 'c1', text: '続き', createdAt: 1 }]);
    closeLocalDb();
    expect((await loadLocalThread('c1')).messages).toHaveLength(2);
    expect(await loadOutbox()).toHaveLength(1);
  });

  it('別のページが版を上げても塞がない (versionchange で接続を手放す)', async () => {
    await setLocalMeta('k', 1);
    // 別タブが版2へ上げる想定。こちらが手放さないと onsuccess が来ず固まる。
    const upgraded = await new Promise((resolve, reject) => {
      const req = indexedDB.open('ai:db:v1', 2);
      req.onsuccess = () => { req.result.close(); resolve(true); };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    });
    expect(upgraded).toBe(true);
  });

  it('open が失敗したら呼び出しは reject し、closeLocalDb のあとなら開き直せる', async () => {
    const real = indexedDB;
    const failing = {
      open() {
        const req = {};
        setTimeout(() => { req.error = new Error('quota'); req.onerror(); }, 0);
        return req;
      },
    };
    globalThis.indexedDB = failing;
    await expect(getLocalMeta('k')).rejects.toThrow('quota');
    // 失敗の Promise は握られたままなので、呼び出し側 (App) はベストエフォートで握りつぶす。
    // 開き直すには closeLocalDb で状態を捨てる。
    closeLocalDb();
    globalThis.indexedDB = real;
    await setLocalMeta('k', 'ok');
    expect(await getLocalMeta('k')).toBe('ok');
  });
});

describe('meta の読み書き', () => {
  it('無いキーは undefined、書いたら読め、上書きできる', async () => {
    expect(await getLocalMeta('x')).toBeUndefined();
    await setLocalMeta('x', { a: 1 });
    expect(await getLocalMeta('x')).toEqual({ a: 1 });
    await setLocalMeta('x', { a: 2 });
    expect(await getLocalMeta('x')).toEqual({ a: 2 });
  });
});

describe('未送信キューの永続化', () => {
  const job = (over = {}) => ({
    key: 'k1', kind: 'answer', id: 'c1', text: '続き', round: 2, attempts: 1, nextAt: 5000, createdAt: 100, ...over,
  });

  it('保存して読み直すと同じ内容 (試行回数・次回時刻・添付も保つ)', async () => {
    const withAtt = job({
      key: 'k2', kind: 'ask', id: undefined, tempId: newTempId(), model: 'm1', engine: 'groq',
      attachments: [{ name: 'a.png', url: 'u', fileId: 'f1', contentType: 'image/png' }],
    });
    await saveOutbox([job(), withAtt]);
    const back = await loadOutbox();
    expect(back).toHaveLength(2);
    expect(back[0]).toMatchObject({ key: 'k1', attempts: 1, nextAt: 5000, id: 'c1' });
    expect(back[1].attachments).toEqual([{ name: 'a.png', url: 'u', fileId: 'f1', contentType: 'image/png' }]);
    expect(back[1].tempId).toBe(withAtt.tempId);
  });

  it('未保存・配列でない値 (壊れたデータ) は空のキュー', async () => {
    expect(await loadOutbox()).toEqual([]);
    await setLocalMeta(OUTBOX_KEY, { not: 'array' });
    expect(await loadOutbox()).toEqual([]);
    await setLocalMeta(OUTBOX_KEY, 'text');
    expect(await loadOutbox()).toEqual([]);
  });

  it('配列に壊れた項目が混ざっていても、正常な項目だけ読む', async () => {
    await setLocalMeta(OUTBOX_KEY, [null, 3, { key: 'bad' }, { ...job(), kind: 'weird' }, job({ key: 'good' })]);
    const back = await loadOutbox();
    expect(back.map((e) => e.key)).toEqual(['good']);
  });

  it('空配列を保存するとキューが空になる (送信完了後の状態)', async () => {
    await saveOutbox([job()]);
    await saveOutbox([]);
    expect(await loadOutbox()).toEqual([]);
  });

  it('配列でない値を渡しても空として保存する', async () => {
    await saveOutbox([job()]);
    await saveOutbox(null);
    expect(await loadOutbox()).toEqual([]);
  });
});

describe('スレッドの永続化', () => {
  it('保存して読み直せる。無い id は null', async () => {
    await saveLocalThread('c1', { messages: MSGS, status: 'replied', title: 'タイトル', engine: 'instinct' });
    const rec = await loadLocalThread('c1');
    expect(rec).toMatchObject({ id: 'c1', status: 'replied', title: 'タイトル', engine: 'instinct' });
    expect(rec.messages.map((m) => m.text)).toEqual(['質問', '回答']);
    expect(rec.savedAt).toBeGreaterThan(0);
    expect(await loadLocalThread('nope')).toBeNull();
  });

  it('id が空・文字列でないときは読み書きとも何もしない', async () => {
    await saveLocalThread('', { messages: MSGS });
    await saveLocalThread(undefined, { messages: MSGS });
    expect(await loadLocalThread('')).toBeNull();
    expect(await loadLocalThread(42)).toBeNull();
    await deleteLocalThread('');
    await deleteLocalThread(null);
  });

  it('同じ id への保存は上書き (古い内容が残らない)', async () => {
    await saveLocalThread('c1', { messages: MSGS, status: 'pending' });
    await saveLocalThread('c1', { messages: [MSGS[0]], status: 'replied' });
    const rec = await loadLocalThread('c1');
    expect(rec.messages).toHaveLength(1);
    expect(rec.status).toBe('replied');
  });

  it('保存済みの壊れたレコード (messages が配列でない等) は欠けを補って読める', async () => {
    await rawPut('threads', { id: 'c1', messages: 'broken', status: 5, title: null, savedAt: 'x' });
    const rec = await loadLocalThread('c1');
    expect(rec).toEqual({ id: 'c1', messages: [], status: '', title: '', engine: '', savedAt: 0 });
  });

  it('本文の無いメッセージを含む古い版のレコードは、本文のあるものだけ残る', async () => {
    await rawPut('threads', { id: 'c1', messages: [{ round: 1, direction: 'out' }, ...MSGS], savedAt: 1 });
    const rec = await loadLocalThread('c1');
    expect(rec.messages.map((m) => m.text)).toEqual(['質問', '回答']);
  });

  it('delete は1件だけ消す。clearLocalThreads は全件消す', async () => {
    await saveLocalThread('c1', { messages: MSGS });
    await saveLocalThread('c2', { messages: MSGS });
    await deleteLocalThread('c1');
    expect(await loadLocalThread('c1')).toBeNull();
    expect(await loadLocalThread('c2')).not.toBeNull();
    await clearLocalThreads();
    expect(await loadLocalThread('c2')).toBeNull();
  });

  it('上限 LOCAL_THREADS_MAX を超えたら、保存が古い順に捨てる (直近分は残る)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); // fake-indexeddb のタイマーは本物のまま
    for (let i = 0; i < LOCAL_THREADS_MAX + 3; i += 1) {
      vi.setSystemTime(new Date(2026, 11, 1, 0, 0, i));
      await saveLocalThread(`t${i}`, { messages: MSGS });
    }
    const kept = [];
    for (let i = 0; i < LOCAL_THREADS_MAX + 3; i += 1) {
      if (await loadLocalThread(`t${i}`)) kept.push(i);
    }
    expect(kept).toHaveLength(LOCAL_THREADS_MAX);
    // 最初の3件 (t0..t2) が捨てられ、最新が残る。
    expect(kept[0]).toBe(3);
    expect(kept[kept.length - 1]).toBe(LOCAL_THREADS_MAX + 2);
  });

  it('いま保存した会話は、上限超過でも捨てられない', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); // fake-indexeddb のタイマーは本物のまま
    for (let i = 0; i < LOCAL_THREADS_MAX; i += 1) {
      vi.setSystemTime(new Date(2026, 11, 1, 0, 0, i));
      await saveLocalThread(`t${i}`, { messages: MSGS });
    }
    vi.setSystemTime(new Date(2026, 11, 1, 1, 0, 0));
    await saveLocalThread('latest', { messages: MSGS });
    expect(await loadLocalThread('latest')).not.toBeNull();
    expect(await loadLocalThread('t0')).toBeNull();
  });
});

describe('一覧の永続化', () => {
  it('保存して読み直せる。未保存は null', async () => {
    expect(await loadLocalList()).toBeNull();
    await saveLocalList([listRow('c1'), listRow('c2')]);
    expect((await loadLocalList()).map((r) => r.id)).toEqual(['c1', 'c2']);
  });

  it('保存済みの空の一覧は null ではなく空配列', async () => {
    await saveLocalList([]);
    expect(await loadLocalList()).toEqual([]);
  });

  it('壊れた値 (配列でない) は null として読む。保存側も配列でなければ書かない', async () => {
    await setLocalMeta(LIST_KEY, { broken: true });
    expect(await loadLocalList()).toBeNull();
    await saveLocalList([listRow('c1')]);
    await saveLocalList('not array');
    expect((await loadLocalList()).map((r) => r.id)).toEqual(['c1']);
  });

  it('仮ID (送信中の仮会話) は保存しない', async () => {
    await saveLocalList([listRow(newTempId()), listRow('c1')]);
    expect((await loadLocalList()).map((r) => r.id)).toEqual(['c1']);
  });

  it('clearLocalList は一覧だけ消し、同じ meta ストアのほかのキーは消さない', async () => {
    await saveLocalList([listRow('c1')]);
    await setLocalMeta('other', 'keep');
    await clearLocalList();
    expect(await loadLocalList()).toBeNull();
    expect(await getLocalMeta('other')).toBe('keep');
  });

  it('未完了の削除IDを保存して読み戻せる (仮IDと重複は落とす)', async () => {
    expect(await loadPendingDeletes()).toEqual([]);
    await savePendingDeletes(['c1', 'c2', 'c1', 'local-abc-0000']);
    expect(await loadPendingDeletes()).toEqual(['c1', 'c2']);
    await savePendingDeletes([]);
    expect(await loadPendingDeletes()).toEqual([]);
  });
});


describe('group snapshots', () => {
  const room = { id: 'group-1', title: 'テスト会話' };
  const groupRows = [{ id: 'reply', text: '結果', author: 'muse', createdAt: '2026-12-21T00:00:00Z' }];
  const scope = 'fixture-session-scope';

  it('keeps group rows separate from direct threads and other sign-ins', async () => {
    await saveLocalThread(room.id, { messages: MSGS });
    await saveLocalGroup(room.id, scope, room, groupRows);
    expect(await loadLocalGroup(room.id, scope)).toEqual({ group: room, messages: groupRows });
    expect(await loadLocalGroup(room.id, 'other-session')).toBeNull();
    expect((await loadLocalThread(room.id)).messages.map((m) => m.text)).toEqual(['質問', '回答']);
  });

  it('removes group snapshots on deletion and on clearing persisted threads', async () => {
    await saveLocalGroup(room.id, scope, room, groupRows);
    await deleteLocalThread(room.id);
    expect(await loadLocalGroup(room.id, scope)).toBeNull();
    await saveLocalGroup(room.id, scope, room, groupRows);
    await clearLocalThreads();
    expect(await loadLocalGroup(room.id, scope)).toBeNull();
  });
});
