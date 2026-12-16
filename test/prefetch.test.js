import { describe, it, expect } from 'vitest';
import { unreadMarker, prefetchTargets, prunePrefetchMarkers } from '../src/lib/prefetch.js';

const replied = {
  id: 'c1', status: 'replied', round: 2, engine: 'Muse',
  created_at: '2026-12-16T01:00:00.000Z', last_activity_at: '2026-12-16T02:00:00.000Z',
  last_reply_id: 'm2',
};

describe('unreadMarker', () => {
  it('uses last_reply_id when the backend provides it', () => {
    expect(unreadMarker(replied)).toBe('reply:m2');
  });

  it('falls back to the round on old backends without last_reply_id', () => {
    const { last_reply_id, ...rest } = replied;
    expect(unreadMarker(rest)).toBe('round:2');
    expect(unreadMarker({ ...rest, round: 3 })).toBe('round:3');
  });

  it('returns an empty marker for missing requests', () => {
    expect(unreadMarker(null)).toBe('');
    expect(unreadMarker(undefined)).toBe('');
  });
});

describe('prefetchTargets', () => {
  it('picks unread replied conversations', () => {
    const targets = prefetchTargets([replied], {}, new Map(), null);
    expect(targets).toEqual([{ id: 'c1', marker: 'reply:m2', engine: 'Muse' }]);
  });

  it('skips conversations that are not unread', () => {
    const pending = { ...replied, id: 'c2', status: 'pending' };
    const seen = { c1: { repliedRound: 2, lastReply: 'm2' } };
    expect(prefetchTargets([pending, replied], seen, new Map(), null)).toEqual([]);
  });

  it('skips the currently open conversation (its own polling fetches it)', () => {
    expect(prefetchTargets([replied], {}, new Map(), 'c1')).toEqual([]);
  });

  it('skips markers already prefetched, and re-picks when the marker changes', () => {
    const prefetched = new Map([['c1', 'reply:m2']]);
    expect(prefetchTargets([replied], {}, prefetched, null)).toEqual([]);
    const newer = { ...replied, last_reply_id: 'm3' };
    expect(prefetchTargets([newer], {}, prefetched, null)).toEqual([
      { id: 'c1', marker: 'reply:m3', engine: 'Muse' },
    ]);
  });

  it('detects a second reply in the same round via last_reply_id', () => {
    // ラウンドだけの判定だと同じラウンドの2通目を見逃す。marker が
    // 変わるので取り直し対象になる。
    const prefetched = new Map([['c1', 'reply:m2']]);
    const second = { ...replied, last_reply_id: 'm2b' };
    expect(prefetchTargets([second], {}, prefetched, null)).toHaveLength(1);
  });
});

describe('prunePrefetchMarkers', () => {
  it('drops markers for conversations no longer in the list', () => {
    const markers = new Map([['c1', 'reply:m2'], ['gone', 'reply:x']]);
    const pruned = prunePrefetchMarkers(markers, [replied]);
    expect([...pruned.entries()]).toEqual([['c1', 'reply:m2']]);
  });
});
