// localDb.js の純関数 (未送信キューまわり) の単体テスト。
// IndexedDB 自体は jsdom に無いため、ここでは純関数だけを検証する。
// 全てダミーデータ。
import { describe, it, expect } from 'vitest';
import {
  isTempId, newTempId, outboxBackoffMs, saneOutboxEntry,
  enqueueOutbox, updateOutboxEntry, removeOutboxEntry,
  dueOutboxEntries, nextOutboxWakeMs, OUTBOX_MAX_ATTEMPTS,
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
