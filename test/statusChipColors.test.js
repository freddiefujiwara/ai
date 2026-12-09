import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
const rule = (sel) => {
  const m = css.match(new RegExp(`\\.status-chip\\.${sel} \\{([^}]*)\\}`));
  return m ? m[1] : '';
};

describe('status chip colors', () => {
  it('返信あり (replied) is the orange family, waiting states are grey', () => {
    expect(rule('replied')).toContain('var(--link-active)');
    expect(rule('replied')).toContain('var(--surface-elevated)');
    expect(rule('pending')).toContain('var(--muted)');
    expect(rule('pending')).toContain('var(--track)');
  });
  it('timeout and failed stay red', () => {
    expect(rule('timeout')).toContain('var(--error)');
    expect(rule('failed')).toContain('var(--error)');
  });
});
