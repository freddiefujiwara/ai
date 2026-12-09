import { describe, it, expect } from 'vitest';
import { tabTitle } from '../src/lib/tabTitle.js';

describe('tabTitle', () => {
  it('adds the unread count in front of the title', () => {
    expect(tabTitle('AI｜藤原史和', 2)).toBe('(2) AI｜藤原史和');
  });
  it('leaves the title alone when nothing is unread', () => {
    expect(tabTitle('AI｜藤原史和', 0)).toBe('AI｜藤原史和');
  });
  it('never stacks badges and caps at 99+', () => {
    expect(tabTitle('(3) AI｜藤原史和', 1)).toBe('(1) AI｜藤原史和');
    expect(tabTitle('AI', 150)).toBe('(99+) AI');
    expect(tabTitle('(3) AI', 0)).toBe('AI');
  });
});
