import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  estimateTokens, formatTokenCount, formatElapsed, buildMeter,
  GROQ_CONTEXT_LIMIT,
} from '../src/lib/meter.js';

describe('estimateTokens', () => {
  it('counts Japanese roughly one token per character', () => {
    expect(estimateTokens('こんにちは')).toBe(5);
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens(null)).toBe(0);
  });
  it('counts ASCII more sparsely', () => {
    expect(estimateTokens('hello world')).toBeLessThan(11);
    expect(estimateTokens('hello world')).toBeGreaterThan(0);
  });
});

describe('format helpers', () => {
  it('formats token counts compactly', () => {
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(999)).toBe('999');
    expect(formatTokenCount(12345)).toBe('12.3k');
    expect(formatTokenCount(GROQ_CONTEXT_LIMIT)).toBe('131k');
  });
  it('formats elapsed time', () => {
    const start = Date.parse('2026-12-10T10:00:00Z');
    expect(formatElapsed(start, start + 30_000)).toBe('1分未満');
    expect(formatElapsed(start, start + 5 * 60_000)).toBe('5分');
    expect(formatElapsed(start, start + 135 * 60_000)).toBe('2時間15分');
    expect(formatElapsed(start, start + 50 * 3600_000)).toBe('2日2時間');
    expect(formatElapsed(NaN, start)).toBe('—');
  });
});

describe('buildMeter', () => {
  const messages = [
    { direction: 'out', text: '質問です', at: '2026-12-10T10:00:00Z' },
    { direction: 'in', text: '回答です', at: '2026-12-10T10:01:00Z' },
  ];
  const now = Date.parse('2026-12-10T12:15:00Z');

  it('labels tokens as an estimate and shows elapsed from the first message', () => {
    const m = buildMeter({ messages, engine: 'Muse', now });
    expect(m.contextLabel).toContain('推定');
    expect(m.elapsedLabel).toBe('経過 2時間15分');
  });

  it('shows no ratio and no cost for Muse / Instinct (unknown limit and price)', () => {
    for (const engine of ['Muse', 'instinct']) {
      const m = buildMeter({ messages, engine, now });
      expect(m.limit).toBeNull();
      expect(m.ratio).toBeNull();
      expect(m.warn).toBe(false);
      expect(m.contextLabel).not.toContain('%');
      expect(m.costLabel).toBe('コスト —');
    }
  });

  it('shows Groq ratio against the known limit and free-tier cost conversion', () => {
    const m = buildMeter({ messages, engine: 'groq', groqModel: 'openai/gpt-oss-120b', now });
    expect(m.limit).toBe(GROQ_CONTEXT_LIMIT);
    expect(m.contextLabel).toContain('/131k');
    expect(m.contextLabel).toContain('%');
    expect(m.costLabel).toContain('無料枠');
    expect(m.costLabel).toContain('換算');
    expect(m.warn).toBe(false);
  });

  it('warns when the estimated context exceeds 70% of the Groq limit', () => {
    const big = [{ direction: 'out', text: 'あ'.repeat(100_000), at: '2026-12-10T10:00:00Z' }];
    const m = buildMeter({ messages: big, engine: 'groq', now });
    expect(m.ratio).toBeGreaterThan(0.7);
    expect(m.warn).toBe(true);
  });

  it('counts the draft in context but not in cost, and handles a new conversation', () => {
    const withDraft = buildMeter({ messages, draft: 'あ'.repeat(100), engine: 'groq', now });
    const without = buildMeter({ messages, engine: 'groq', now });
    expect(withDraft.contextTokens).toBeGreaterThan(without.contextTokens);
    expect(withDraft.costLabel).toBe(without.costLabel);

    const fresh = buildMeter({ messages: [], engine: 'groq', now });
    expect(fresh.contextLabel).toContain('推定0');
    expect(fresh.elapsedLabel).toBe('経過 —');
  });

  it('prefers the conversation created_at for elapsed time', () => {
    const m = buildMeter({
      messages, engine: 'Muse', now, startedAt: '2026-12-10T09:00:00Z',
    });
    expect(m.elapsedLabel).toBe('経過 3時間15分');
  });
});

describe('meter placement', () => {
  it('renders in the thread head with reserved space and a warn color', () => {
    const app = readFileSync('src/components/ThreadHead.vue', 'utf8');
    expect(app).toContain('class="thread-meter"');
    expect(app).toContain('meter.warn');
    const css = readFileSync('src/style.css', 'utf8');
    const meter = css.match(/\.thread-meter \{([^}]*)\}/)[1];
    expect(meter).toContain('min-height');
    expect(css.match(/\.thread-meter\.warn \{([^}]*)\}/)[1]).toContain('var(--error)');
  });
});
