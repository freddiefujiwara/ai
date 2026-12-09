import { describe, it, expect } from 'vitest';
import { dayLabel, withDateSeparators } from '../src/lib/dateSep.js';

const now = new Date(2026, 11, 10, 12, 0, 0);
const iso = (y, mo, d, h = 9) => new Date(y, mo - 1, d, h, 0, 0).toISOString();

describe('dayLabel', () => {
  it('says 今日 / 昨日 / the date with a weekday', () => {
    expect(dayLabel(iso(2026, 12, 10), now)).toBe('今日');
    expect(dayLabel(iso(2026, 12, 9), now)).toBe('昨日');
    expect(dayLabel(iso(2026, 12, 7), now)).toBe('2026/12/7(月)');
    expect(dayLabel('', now)).toBe('');
    expect(dayLabel('xx', now)).toBe('');
  });
});

describe('withDateSeparators', () => {
  it('marks only where the day changes', () => {
    const out = withDateSeparators([
      { at: iso(2026, 12, 9, 8) }, { at: iso(2026, 12, 9, 20) },
      { at: iso(2026, 12, 10, 1) }, { at: '' },
    ], now);
    expect(out.map((m) => m.sep)).toEqual(['昨日', '', '今日', '']);
  });
});
