// 小さい lib の境界値 (空・null・未知値) の追加テスト。
import { describe, it, expect } from 'vitest';
import { quotedDraft } from '../src/lib/quote.js';
import { mentionQuery, mentionCandidates, applyMention } from '../src/lib/mention.js';
import { groqModelToKey, groqModelFromKey, normalizeGroqModel, loadGroqModelPref, saveGroqModelPref } from '../src/lib/model.js';
import { dayKey, dayLabel, withDateSeparators } from '../src/lib/dateSep.js';

describe('lib edge cases', () => {
  it('quotedDraft handles empty/long/multiline', () => {
    expect(quotedDraft('', '')).toBe('> \n\n');
    expect(quotedDraft(null, null)).toBe('> \n\n');
    expect(quotedDraft('下書き  ', 'a\nb')).toBe('下書き\n\n> a\n> b\n\n');
    expect(quotedDraft('', 'x'.repeat(301))).toContain('…');
  });
  it('mention helpers handle empty and non-mentions', () => {
    expect(mentionQuery('', 0)).toBeNull();
    expect(mentionQuery(null, 0)).toBeNull();
    expect(mentionQuery('mail@example', 12)).toBeNull();
    expect(mentionQuery('@D', 2)).toEqual({ start: 0, query: 'D' });
    expect(mentionQuery('hi @', 4)).toEqual({ start: 3, query: '' });
    expect(mentionCandidates('')).toHaveLength(4);
    expect(mentionCandidates(null)).toHaveLength(4);
    expect(mentionCandidates('zz')).toEqual([]);
    expect(applyMention('@D rest', 0, 2, 'Duet')).toEqual({ text: '@Duet  rest', caret: 6 });
  });
  it('model helpers normalize unknown values and storage failures', () => {
    expect(normalizeGroqModel('unknown')).toBe('openai/gpt-oss-120b');
    expect(groqModelToKey('unknown')).toBe('120b');
    expect(groqModelToKey('openai/gpt-oss-20b')).toBe('20b');
    expect(groqModelFromKey('qwen')).toBe('qwen/qwen3.8-27b');
    expect(groqModelFromKey('nope')).toBeNull();
    const bad = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
    expect(loadGroqModelPref(bad)).toBe('openai/gpt-oss-120b');
    expect(() => saveGroqModelPref('unknown', bad)).not.toThrow();
    const mem = new Map();
    const ok = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
    saveGroqModelPref('openai/gpt-oss-20b', ok);
    expect(loadGroqModelPref(ok)).toBe('openai/gpt-oss-20b');
  });
  it('dateSep handles invalid and boundaries', () => {
    const now = new Date(2026, 11, 23, 12);
    expect(dayKey('')).toBe('');
    expect(dayKey(null)).toBe('');
    expect(dayKey('not-a-date')).toBe('');
    expect(dayLabel('', now)).toBe('');
    expect(dayLabel(new Date(2026, 11, 23, 1).toISOString(), now)).toBe('今日');
    expect(dayLabel(new Date(2026, 11, 22, 1).toISOString(), now)).toBe('昨日');
    expect(dayLabel(new Date(2026, 11, 20, 1).toISOString(), now)).toContain('2026/12/20');
    expect(withDateSeparators(null, now)).toEqual([]);
    expect(withDateSeparators([null, { at: '' }, { at: new Date(2026, 11, 23).toISOString() }, { at: new Date(2026, 11, 23, 2).toISOString() }], now)
      .map((m) => m.sep)).toEqual(['', '', '今日', '']);
  });
});
