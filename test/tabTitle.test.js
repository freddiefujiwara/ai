import { describe, it, expect } from 'vitest';
import { tabTitle } from '../src/lib/tabTitle.js';

describe('tabTitle', () => {
  it('adds the unread count in front of the title', () => {
    expect(tabTitle('AI', 2)).toBe('(2) AI');
  });
  it('leaves the title alone when nothing is unread', () => {
    expect(tabTitle('AI', 0)).toBe('AI');
  });
  it('never stacks badges and caps at 99+', () => {
    expect(tabTitle('(3) AI', 1)).toBe('(1) AI');
    expect(tabTitle('AI', 150)).toBe('(99+) AI');
    expect(tabTitle('(3) AI', 0)).toBe('AI');
  });
});
