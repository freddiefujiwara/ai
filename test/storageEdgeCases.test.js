import { describe, it, expect } from 'vitest';
import { saveSession, loadSession, clearSession, sessionKey } from '../src/lib/session.js';
import { loadSeen, saveSeen, markSeen, isUnread, seedSeen, pruneSeen, unreadIds } from '../src/lib/seen.js';

const throwing = {
  getItem() { throw new Error('denied'); },
  setItem() { throw new Error('quota'); },
  removeItem() { throw new Error('denied'); },
};
function mem(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

describe('session storage edge cases', () => {
  it('never throws when storage is unavailable', () => {
    expect(() => saveSession({ token: 't' }, throwing, {})).not.toThrow();
    expect(loadSession(throwing, {})).toBeNull();
    expect(() => clearSession(throwing, {})).not.toThrow();
  });
  it('ignores sessions without a token and corrupt JSON', () => {
    const st = mem();
    saveSession(null, st, {});
    saveSession({ role: 'owner' }, st, {});
    expect(loadSession(st, {})).toBeNull();
    st.setItem(sessionKey({}), '{oops');
    expect(loadSession(st, {})).toBeNull();
    st.setItem(sessionKey({}), 'null');
    expect(loadSession(st, {})).toBeNull();
    st.setItem(sessionKey({}), JSON.stringify({ role: 'x' }));
    expect(loadSession(st, {})).toBeNull();
  });
  it('defaults role to owner and keeps an unparsable expiry', () => {
    const st = mem();
    st.setItem(sessionKey({}), JSON.stringify({ token: 't', expiresAt: 'not-a-date' }));
    expect(loadSession(st, {})).toEqual({ token: 't', role: 'owner', expiresAt: 'not-a-date' });
  });
  it('keeps production and staging sessions separate', () => {
    const st = mem();
    saveSession({ token: 'prod' }, st, {});
    expect(loadSession(st, { VITE_STAGING: '1' })).toBeNull();
  });
});

describe('seen storage edge cases', () => {
  it('survives unavailable storage and corrupt data', () => {
    expect(loadSeen(throwing, {})).toEqual({});
    expect(() => saveSeen({ a: { repliedRound: 1 } }, throwing, {})).not.toThrow();
    const st = mem({ 'ai:seen:v1': '{oops' });
    expect(loadSeen(st, {})).toEqual({});
    expect(loadSeen(mem({ 'ai:seen:v1': '[1]' }), {})).toEqual({});
    expect(loadSeen(mem({ 'ai:seen:v1': 'null' }), {})).toEqual({});
  });
  it('drops entries with non-numeric rounds', () => {
    const st = mem({ 'ai:seen:v1': JSON.stringify({ a: { repliedRound: 2 }, b: { repliedRound: 'x' } }) });
    expect(loadSeen(st, {})).toEqual({ a: { repliedRound: 2 } });
  });
  it('handles missing inputs gracefully', () => {
    expect(markSeen(undefined, '', 1)).toEqual({});
    expect(markSeen({ a: { repliedRound: 1 } }, '', 3)).toEqual({ a: { repliedRound: 1 } });
    expect(markSeen({}, 'a', 'zz')).toEqual({ a: { repliedRound: 1 } });
    expect(seedSeen(null)).toEqual({});
    expect(seedSeen([null, { id: 'a', status: 'pending' }, { id: 'b', status: 'replied' }])).toEqual({ b: { repliedRound: 1 } });
    expect(pruneSeen(null, null)).toEqual({});
    expect(isUnread(null, {})).toBe(false);
    expect(isUnread({ id: 'a', status: 'replied' }, null)).toBe(true);
    expect(unreadIds(null, {})).toEqual([]);
  });
  it('a newer round makes a seen conversation unread again', () => {
    const seen = markSeen({}, 'a', 1);
    expect(isUnread({ id: 'a', status: 'replied', round: 1 }, seen)).toBe(false);
    expect(isUnread({ id: 'a', status: 'replied', round: 2 }, seen)).toBe(true);
  });
});
