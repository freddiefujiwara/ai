import { describe, it, expect } from 'vitest';
import { normalizeRequests, mergeMessages, sameMessages, messageKey, threadTitle, shouldPoll, formatDateTime, statusLabel, displayTitle, normalizeEngine, engineLabel, isSlackEngine } from '../src/lib/chat.js';

describe('normalizeRequests', () => {
  it('drops junk and duplicate ids, keeps order', () => {
    const out = normalizeRequests([
      { id: 'a', status: 'replied', round: 2 },
      { id: 'a', status: 'pending', round: 1 },
      { status: 'pending' },
      null,
      { id: 'b' },
    ]);
    expect(out.map((r) => r.id)).toEqual(['a', 'b']);
    expect(out[0].round).toBe(2);
    expect(out[1].status).toBe('pending');
  });
  it('keeps title and preview, defaults them to empty strings', () => {
    const out = normalizeRequests([
      { id: 'a', title: 'Named', preview: 'First line' },
      { id: 'b' },
    ]);
    expect(out[0].title).toBe('Named');
    expect(out[0].preview).toBe('First line');
    expect(out[1].title).toBe('');
    expect(out[1].preview).toBe('');
  });
  it('returns [] for non-arrays', () => {
    expect(normalizeRequests(null)).toEqual([]);
  });

  it('keeps last_reply_id when the server sends one', () => {
    const out = normalizeRequests([
      { id: 'a', status: 'replied', last_reply_id: '100.000001' },
      { id: 'b', status: 'replied' },
      { id: 'c', status: 'replied', last_reply_id: 123 },
    ]);
    expect(out[0].last_reply_id).toBe('100.000001');
    expect(out[1].last_reply_id).toBe('');
    expect(out[2].last_reply_id).toBe('');
  });
  it('carries the engine, defaulting anything unknown to Muse', () => {
    const out = normalizeRequests([
      { id: 'a', engine: 'groq' },
      { id: 'b', engine: 'Muse' },
      { id: 'c' },
      { id: 'd', engine: 'bogus' },
      { id: 'e', engine: 'instinct' },
      { id: 'f', engine: 'muse-slack' },
    ]);
    expect(out.map((r) => r.engine)).toEqual(['groq', 'Muse', 'Muse', 'Muse', 'instinct', 'muse-slack']);
  });
});

describe('engine helpers', () => {
  it('normalizeEngine keeps groq and instinct', () => {
    expect(normalizeEngine('groq')).toBe('groq');
    expect(normalizeEngine('instinct')).toBe('instinct');
    expect(normalizeEngine('muse-slack')).toBe('muse-slack');
    expect(normalizeEngine('Muse')).toBe('Muse');
    expect(normalizeEngine(undefined)).toBe('Muse');
    expect(normalizeEngine(null)).toBe('Muse');
  });
  it('engineLabel names all engines', () => {
    expect(engineLabel('groq')).toBe('Groq');
    expect(engineLabel('instinct')).toBe('Instinct');
    expect(engineLabel('muse-slack')).toBe('Muse（Slack経由）');
    expect(engineLabel('Muse')).toBe('Muse');
    expect(engineLabel(undefined)).toBe('Muse');
  });
  it('isSlackEngine covers instinct and muse-slack only', () => {
    expect(isSlackEngine('instinct')).toBe(true);
    expect(isSlackEngine('muse-slack')).toBe(true);
    expect(isSlackEngine('Muse')).toBe(false);
    expect(isSlackEngine('groq')).toBe(false);
  });
});

describe('mergeMessages', () => {
  const out1 = { round: 1, direction: 'out', text: 'hi', at: '2026-11-25T00:00:00.000Z' };
  const in1 = { round: 1, direction: 'in', text: 'hello', at: '2026-11-25T00:01:00.000Z' };
  it('dedupes and orders out before in within a round', () => {
    expect(mergeMessages([out1], [in1, out1])).toEqual([out1, in1]);
    expect(mergeMessages([], [])).toEqual([]);
  });
});

describe('mergeMessages attachments', () => {
  it('keeps normalized attachments, dropping entries without a usable url', () => {
    const out = mergeMessages([], [{
      round: 1, direction: 'in', text: 'see attached', at: '2026-11-25T00:02:00.000Z',
      attachments: [
        { name: 'a.png', url: 'https://example.com/a.png' },
        { name: 'no-url' },
        { url: '' },
        null,
        { url: 'https://example.com/b.png' },
      ],
    }]);
    expect(out).toHaveLength(1);
    expect(out[0].attachments).toEqual([
      { name: 'a.png', url: 'https://example.com/a.png' },
      { name: '', url: 'https://example.com/b.png' },
    ]);
  });
  it('adds no attachments key when there are none (backward compatible)', () => {
    const plain = { round: 1, direction: 'in', text: 'plain', at: '2026-11-25T00:03:00.000Z' };
    expect(mergeMessages([], [plain])[0]).not.toHaveProperty('attachments');
    expect(mergeMessages([], [{ ...plain, attachments: [] }])[0]).not.toHaveProperty('attachments');
    expect(mergeMessages([], [{ ...plain, attachments: 'junk' }])[0]).not.toHaveProperty('attachments');
  });
  it('lets a later payload without attachments keep it simple, and one with attachments win', () => {
    const base = { round: 1, direction: 'in', text: 'hi', at: '2026-11-25T00:04:00.000Z' };
    const withImg = { ...base, attachments: [{ name: 'x.png', url: 'https://example.com/x.png' }] };
    expect(mergeMessages([base], [withImg])[0].attachments).toEqual([
      { name: 'x.png', url: 'https://example.com/x.png' },
    ]);
  });
});

describe('displayTitle', () => {
  it('prefers the custom title, then preview, then the date', () => {
    expect(displayTitle({ title: 'Named', preview: 'Prev', created_at: '2026-11-25T00:00:00.000Z' })).toBe('Named');
    expect(displayTitle({ title: '', preview: 'Prev', created_at: '2026-11-25T00:00:00.000Z' })).toBe('Prev');
    expect(displayTitle({ title: '', preview: '', created_at: '2026-11-25T00:00:00.000Z' })).toContain('2026');
    // an old backend that returns neither title nor preview still works
    expect(displayTitle({ created_at: '2026-11-25T00:00:00.000Z' })).toContain('2026');
    expect(displayTitle({})).toBe('会話');
    expect(displayTitle(null)).toBe('会話');
  });
});

describe('threadTitle / labels / polling', () => {
  it('uses the first outgoing line', () => {
    expect(threadTitle([{ direction: 'out', text: '一行目\n二行目' }])).toBe('一行目');
    expect(threadTitle([], '2026-11-25T00:00:00.000Z')).toContain('2026');
  });
  it('labels and poll decision', () => {
    expect(statusLabel('pending')).toBe('返信待ち');
    expect(shouldPoll('pending')).toBe(true);
    expect(shouldPoll('replied')).toBe(false);
  });
  it('formats dates, empty on garbage', () => {
    expect(formatDateTime('not-a-date')).toBe('');
    expect(formatDateTime('2026-11-25T05:47:00.000Z')).toMatch(/2026\/11\/25/);
  });
});

describe('mergeMessages duplicates and ordering', () => {
  it('treats a local optimistic message and the server copy (different at) as one', () => {
    const local = [{ round: 2, direction: 'out', text: '同じ文', at: '2026-12-10T07:00:00.123Z' }];
    const server = [{ round: 2, direction: 'out', text: '同じ文', at: '2026-12-10T07:00:01.456Z' }];
    const merged = mergeMessages(local, server);
    expect(merged).toHaveLength(1);
    expect(merged[0].at).toBe('2026-12-10T07:00:01.456Z');
  });

  it('keeps different texts in the same round and orders by time in milliseconds', () => {
    const merged = mergeMessages([], [
      { round: 1, direction: 'in', text: 'b', at: '2026-12-10T07:00:00.900Z' },
      { round: 1, direction: 'in', text: 'a', at: '2026-12-10T07:00:00.100Z' },
    ]);
    expect(merged.map((m) => m.text)).toEqual(['a', 'b']);
  });
});

describe('mergeMessages identity and sameMessages', () => {
  it('keeps object references for unchanged messages across polls', () => {
    const first = mergeMessages([], [
      { round: 1, direction: 'out', text: 'hello', at: '2026-12-14T07:00:00.000Z' },
      { round: 1, direction: 'in', text: 'hi there', at: '2026-12-14T07:00:10.000Z' },
    ]);
    const second = mergeMessages(first, [
      { round: 1, direction: 'out', text: 'hello', at: '2026-12-14T07:00:00.000Z' },
      { round: 1, direction: 'in', text: 'hi there', at: '2026-12-14T07:00:10.000Z' },
    ]);
    expect(sameMessages(first, second)).toBe(true);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
  });

  it('reuses unchanged entries while replacing only what changed', () => {
    const first = mergeMessages([], [
      { round: 1, direction: 'out', text: 'hello', at: '2026-12-14T07:00:00.000Z' },
      { round: 1, direction: 'in', text: 'draft reply', at: '2026-12-14T07:00:10.000Z' },
    ]);
    const second = mergeMessages(first, [
      { round: 1, direction: 'out', text: 'hello', at: '2026-12-14T07:00:00.000Z' },
      { round: 1, direction: 'in', text: 'draft reply', at: '2026-12-14T07:00:12.000Z' },
      { round: 1, direction: 'in', text: 'another reply', at: '2026-12-14T07:00:20.000Z' },
    ]);
    expect(sameMessages(first, second)).toBe(false);
    // 変わったのは at が更新された返信だけ。送信文は同じ参照のまま。
    expect(second[0]).toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    expect(second[1].at).toBe('2026-12-14T07:00:12.000Z');
    expect(second).toHaveLength(3);
  });

  it('treats attachment changes as changes', () => {
    const base = { round: 1, direction: 'in', text: 'see this', at: '2026-12-14T07:00:10.000Z' };
    const first = mergeMessages([], [{ ...base, attachments: [{ name: 'a.png', url: 'https://example.invalid/a' }] }]);
    const same = mergeMessages(first, [{ ...base, attachments: [{ name: 'a.png', url: 'https://example.invalid/a' }] }]);
    expect(same[0]).toBe(first[0]);
    const changed = mergeMessages(first, [{ ...base, attachments: [{ name: 'b.png', url: 'https://example.invalid/b' }] }]);
    expect(changed[0]).not.toBe(first[0]);
  });
});

describe('sameMessages', () => {
  it('compares by item identity', () => {
    const m = { round: 1, direction: 'out', text: 'a', at: '' };
    expect(sameMessages([m], [m])).toBe(true);
    expect(sameMessages([m], [{ ...m }])).toBe(false);
    expect(sameMessages([], [])).toBe(true);
    expect(sameMessages([m], [])).toBe(false);
    expect(sameMessages(null, [])).toBe(false);
  });
});

describe('messageKey', () => {
  it('is stable for the same content and differs by direction and text', () => {
    const a = { round: 2, direction: 'in', text: 'hi' };
    const b = { round: 2, direction: 'in', text: 'hi' };
    expect(messageKey(a)).toBe(messageKey(b));
    expect(messageKey(a)).not.toBe(messageKey({ ...a, direction: 'out' }));
    expect(messageKey(a)).not.toBe(messageKey({ ...a, text: 'bye' }));
    expect(messageKey(a)).not.toBe(messageKey({ ...a, round: 3 }));
  });
});
