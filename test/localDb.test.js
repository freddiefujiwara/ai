// localDb.js の純関数 (未送信キューまわり) の単体テスト。
// IndexedDB 自体は jsdom に無いため、ここでは純関数だけを検証する。
// 全てダミーデータ。
import { describe, it, expect } from 'vitest';
import {
  isTempId, newTempId, outboxBackoffMs, saneOutboxEntry,
  enqueueOutbox, updateOutboxEntry, removeOutboxEntry,
  dueOutboxEntries, nextOutboxWakeMs, OUTBOX_MAX_ATTEMPTS,
  saneThreadRecord, planThreadPrune, LOCAL_THREADS_MAX,
  saneListSnapshot, LOCAL_LIST_MAX,
  sanePendingDeletes, addPendingDelete, removePendingDelete,
} from '../src/lib/localDb.js';

const askJob = (over = {}) => ({
  key: 'k1', kind: 'ask', engine: 'Muse', text: '質問',
  tempId: 'local-abc-0000', round: 1, createdAt: 1000, ...over,
});
const answerJob = (over = {}) => ({
  key: 'k2', kind: 'answer', engine: 'Muse', text: '続き',
  id: 'c1', round: 2, createdAt: 2000, ...over,
});

describe('isTempId / newTempId', () => {
  it('local- で始まるIDだけを仮IDとみなす', () => {
    expect(isTempId('local-x')).toBe(true);
    expect(isTempId(newTempId())).toBe(true);
    expect(isTempId('c1')).toBe(false);
    expect(isTempId('')).toBe(false);
    expect(isTempId(null)).toBe(false);
  });

  it('仮IDは毎回ちがう', () => {
    expect(newTempId()).not.toBe(newTempId());
  });
});

describe('outboxBackoffMs', () => {
  it('指数バックオフ (2s, 4s, 8s, 16s, 32s) で頭打ち', () => {
    expect(outboxBackoffMs(1)).toBe(2000);
    expect(outboxBackoffMs(2)).toBe(4000);
    expect(outboxBackoffMs(3)).toBe(8000);
    expect(outboxBackoffMs(4)).toBe(16000);
    expect(outboxBackoffMs(5)).toBe(32000);
    expect(outboxBackoffMs(99)).toBe(32000);
    expect(outboxBackoffMs(0)).toBe(2000);
  });
});

describe('saneOutboxEntry', () => {
  it('正常なエントリをそろえる', () => {
    const e = saneOutboxEntry(askJob({ model: 'm1', attachments: [{ fileId: 'f1', name: 'a.png', url: 'u' }] }));
    expect(e).toMatchObject({
      key: 'k1', kind: 'ask', engine: 'Muse', text: '質問',
      tempId: 'local-abc-0000', round: 1, attempts: 0, nextAt: 0, createdAt: 1000,
      model: 'm1',
    });
    expect(e.attachments).toEqual([{ fileId: 'f1', name: 'a.png', url: 'u' }]);
  });

  it('fileId の無い添付は落とす', () => {
    const e = saneOutboxEntry(answerJob({ attachments: [{ name: 'x' }] }));
    expect(e.attachments).toBeUndefined();
  });

  it('必須項目が欠けたものは null', () => {
    expect(saneOutboxEntry(null)).toBeNull();
    expect(saneOutboxEntry({})).toBeNull();
    expect(saneOutboxEntry({ kind: 'ask', key: 'k', text: 't' })).toBeNull(); // tempId なし
    expect(saneOutboxEntry({ kind: 'answer', key: 'k', text: 't' })).toBeNull(); // id なし
    expect(saneOutboxEntry({ kind: 'ask', key: 'k', text: 't', tempId: 'c1' })).toBeNull(); // 仮IDでない
    expect(saneOutboxEntry({ kind: 'other', key: 'k', text: 't' })).toBeNull();
  });
});

describe('enqueue / update / remove', () => {
  it('同じ key は新しいものに置き換える', () => {
    let entries = enqueueOutbox([], askJob());
    entries = enqueueOutbox(entries, askJob({ text: '書き換え' }));
    expect(entries).toHaveLength(1);
    expect(entries[0].text).toBe('書き換え');
  });

  it('update と remove', () => {
    let entries = enqueueOutbox([], askJob());
    entries = enqueueOutbox(entries, answerJob());
    entries = updateOutboxEntry(entries, 'k1', { attempts: 3, nextAt: 5000 });
    expect(entries.find((e) => e.key === 'k1')).toMatchObject({ attempts: 3, nextAt: 5000 });
    expect(entries.find((e) => e.key === 'k2')).toMatchObject({ attempts: 0 });
    entries = removeOutboxEntry(entries, 'k1');
    expect(entries.map((e) => e.key)).toEqual(['k2']);
  });
});

describe('dueOutboxEntries', () => {
  it('待ち時間が来ていて試行上限内のものを古い順に返す', () => {
    const entries = [
      answerJob({ key: 'newer', createdAt: 3000 }),
      askJob({ key: 'older', createdAt: 1000 }),
      answerJob({ key: 'waiting', createdAt: 500, nextAt: 999999 }),
      answerJob({ key: 'gaveup', createdAt: 100, attempts: OUTBOX_MAX_ATTEMPTS }),
    ];
    const due = dueOutboxEntries(entries, 10000);
    expect(due.map((e) => e.key)).toEqual(['older', 'newer']);
  });

  it('仮ID宛ての answer は送らない (ask の付け替え待ち)', () => {
    const entries = [answerJob({ id: 'local-abc-0000' })];
    expect(dueOutboxEntries(entries, 10000)).toEqual([]);
  });
});

describe('nextOutboxWakeMs', () => {
  it('最も早い nextAt までの待ち時間。無ければ null', () => {
    expect(nextOutboxWakeMs([], 1000)).toBeNull();
    expect(nextOutboxWakeMs([answerJob({ attempts: OUTBOX_MAX_ATTEMPTS })], 1000)).toBeNull();
    expect(nextOutboxWakeMs([answerJob({ nextAt: 5000 })], 1000)).toBe(4000);
    expect(nextOutboxWakeMs([answerJob({ nextAt: 500 })], 1000)).toBe(0);
  });
});

const threadRecord = (over = {}) => ({
  id: 'c1',
  messages: [
    { round: 1, direction: 'out', text: '質問', at: '2026-11-25T01:00:00.000Z' },
    { round: 1, direction: 'in', text: '回答', at: '2026-11-25T01:00:05.000Z' },
  ],
  status: 'replied', title: 'タイトル', engine: 'Muse', savedAt: 1000,
  ...over,
});

describe('saneThreadRecord', () => {
  it('正常なレコードをそろえる', () => {
    const r = saneThreadRecord(threadRecord());
    expect(r).toMatchObject({ id: 'c1', status: 'replied', title: 'タイトル', engine: 'Muse', savedAt: 1000 });
    expect(r.messages).toHaveLength(2);
  });

  it('id が無いもの・オブジェクトでないものは null', () => {
    expect(saneThreadRecord(null)).toBeNull();
    expect(saneThreadRecord('c1')).toBeNull();
    expect(saneThreadRecord(threadRecord({ id: '' }))).toBeNull();
    expect(saneThreadRecord(threadRecord({ id: 1 }))).toBeNull();
  });

  it('欠けた項目は既定値に、本文の無いメッセージは落とす', () => {
    const r = saneThreadRecord({ id: 'c1', messages: [{ direction: 'out' }, { text: '本文', at: 'x' }] });
    expect(r.messages).toHaveLength(1);
    expect(r.status).toBe('');
    expect(r.title).toBe('');
    expect(r.engine).toBe('');
    expect(r.savedAt).toBe(0);
  });

  it('メッセージは画面と同じ規則で重複をまとめて並べる', () => {
    const msg = { round: 1, direction: 'out', text: '同じ文', at: '2026-11-25T01:00:00.000Z' };
    const r = saneThreadRecord(threadRecord({ messages: [msg, { ...msg }] }));
    expect(r.messages).toHaveLength(1);
  });
});

describe('planThreadPrune', () => {
  it('件数が収まっていれば捨てない', () => {
    expect(planThreadPrune([threadRecord(), threadRecord({ id: 'c2' })], 50)).toEqual([]);
    expect(planThreadPrune([], 50)).toEqual([]);
  });

  it('保存が新しい順に max 件を残し、古い id を返す', () => {
    const records = [
      threadRecord({ id: 'oldest', savedAt: 100 }),
      threadRecord({ id: 'newest', savedAt: 300 }),
      threadRecord({ id: 'middle', savedAt: 200 }),
    ];
    expect(planThreadPrune(records, 2)).toEqual(['oldest']);
  });

  it('savedAt の無いものは最も古い扱い', () => {
    const records = [
      threadRecord({ id: 'noSavedAt', savedAt: 0 }),
      threadRecord({ id: 'c2', savedAt: 100 }),
    ];
    expect(planThreadPrune(records, 1)).toEqual(['noSavedAt']);
  });

  it('上限の既定値は LOCAL_THREADS_MAX', () => {
    const records = Array.from({ length: LOCAL_THREADS_MAX + 1 }, (_, i) =>
      threadRecord({ id: `c${i}`, savedAt: i }));
    expect(planThreadPrune(records)).toEqual(['c0']);
  });
});

const listRow = (over = {}) => ({
  id: 'c1', engine: 'Muse', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:05.000Z',
  title: '', preview: '最初の質問', ...over,
});

describe('saneListSnapshot', () => {
  it('正常な一覧を画面と同じ形にそろえる', () => {
    const list = saneListSnapshot([listRow()]);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({
      id: 'c1', engine: 'Muse', status: 'replied', round: 1,
      created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:05.000Z',
      title: '', preview: '最初の質問', last_reply_id: '',
    });
  });

  it('配列でなければ null (未保存・壊れたデータ)', () => {
    expect(saneListSnapshot(undefined)).toBeNull();
    expect(saneListSnapshot(null)).toBeNull();
    expect(saneListSnapshot('c1')).toBeNull();
    expect(saneListSnapshot({ 0: listRow() })).toBeNull();
  });

  it('空配列は有効なスナップショット (保存済みの空の一覧)', () => {
    expect(saneListSnapshot([])).toEqual([]);
  });

  it('id の無いもの・重複した id は落とす', () => {
    const list = saneListSnapshot([
      listRow(), { ...listRow(), preview: '重複' }, listRow({ id: '' }), null,
    ]);
    expect(list.map((r) => r.id)).toEqual(['c1']);
  });

  it('送信中の仮会話 (仮ID) は残さない (outbox 側が復元する)', () => {
    const list = saneListSnapshot([listRow({ id: 'local-abc-0000' }), listRow({ id: 'c2' })]);
    expect(list.map((r) => r.id)).toEqual(['c2']);
  });

  it('上限 LOCAL_LIST_MAX を超えた分は末尾から捨てる', () => {
    const rows = Array.from({ length: LOCAL_LIST_MAX + 5 }, (_, i) => listRow({ id: `c${i}` }));
    const list = saneListSnapshot(rows);
    expect(list).toHaveLength(LOCAL_LIST_MAX);
    expect(list.at(-1).id).toBe(`c${LOCAL_LIST_MAX - 1}`);
  });
});

describe('未完了の削除キュー (純関数)', () => {
  it('不正な値・仮ID・重複を落として、IDだけの配列にそろえる', () => {
    expect(sanePendingDeletes(null)).toEqual([]);
    expect(sanePendingDeletes(['c1', '', 5, 'local-abc-0000', 'c1', 'c2'])).toEqual(['c1', 'c2']);
  });

  it('addPendingDelete は重複なく足し、removePendingDelete は外す', () => {
    let list = addPendingDelete([], 'c1');
    list = addPendingDelete(list, 'c2');
    list = addPendingDelete(list, 'c1');
    expect(list).toEqual(['c1', 'c2']);
    expect(removePendingDelete(list, 'c1')).toEqual(['c2']);
    expect(removePendingDelete(undefined, 'c1')).toEqual([]);
  });
});
