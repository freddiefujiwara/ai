import { describe, it, expect } from 'vitest';
import { waitStatus, formatElapsed } from '../src/lib/waitStatus.js';

const T0 = '2026-12-10T00:00:00.000Z';
const at = (min) => Date.parse(T0) + min * 60_000;

describe('formatElapsed', () => {
  it('formats minutes and hours', () => {
    expect(formatElapsed(30_000)).toBe('');
    expect(formatElapsed(60_000)).toBe('1分');
    expect(formatElapsed(59 * 60_000 + 59_000)).toBe('59分');
    expect(formatElapsed(60 * 60_000)).toBe('1時間');
    expect(formatElapsed(125 * 60_000)).toBe('2時間5分');
    expect(formatElapsed(26 * 3600_000)).toBe('1日');
    expect(formatElapsed(NaN)).toBe('');
  });
});

describe('waitStatus', () => {
  it('pending under a minute is 送信済み', () => {
    expect(waitStatus({ status: 'pending', since: T0, now: at(0.5) })).toEqual({ kind: 'pending', label: '送信済み' });
  });
  it('pending shows elapsed minutes', () => {
    expect(waitStatus({ status: 'pending', since: T0, now: at(3) })).toEqual({ kind: 'pending', label: '返信待ち 3分' });
  });
  it('timeout keeps the elapsed time and the timeout style', () => {
    expect(waitStatus({ status: 'timeout', since: T0, now: at(12) })).toEqual({ kind: 'timeout', label: '返信待ち 12分' });
  });
  it('replied is 返信あり', () => {
    expect(waitStatus({ status: 'sent', since: T0, now: at(99) })).toEqual({ kind: 'pending', label: '送信済み' });
    expect(waitStatus({ status: 'replied', since: T0, now: at(99) })).toEqual({ kind: 'replied', label: '返信あり' });
  });
  it('a local send failure wins over every server status', () => {
    expect(waitStatus({ status: 'replied', since: T0, now: at(1), failed: true })).toEqual({ kind: 'failed', label: '失敗' });
  });
  it('unknown time just says 返信待ち', () => {
    expect(waitStatus({ status: 'pending', since: '', now: at(1) })).toEqual({ kind: 'pending', label: '返信待ち' });
  });
});
