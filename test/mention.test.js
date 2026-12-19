import { describe, expect, it } from 'vitest';
import { applyMention, mentionCandidates, mentionQuery } from '../src/lib/mention.js';

describe('mention picker', () => {
  it('detects an unfinished mention at the caret', () => {
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionQuery('お願い @Du', 7)).toEqual({ start: 4, query: 'Du' });
    expect(mentionQuery('a@Du', 4)).toBeNull();
    expect(mentionQuery('@Duet 済み', 8)).toBeNull();
  });
  it('filters candidates including @all', () => {
    expect(mentionCandidates('')).toEqual(['Duet', 'Muse', 'Instinct', 'all']);
    expect(mentionCandidates('d')).toEqual(['Duet']);
    expect(mentionCandidates('a')).toEqual(['all']);
    expect(mentionCandidates('x')).toEqual([]);
  });
  it('applies the chosen mention', () => {
    expect(applyMention('お願い @Du 続き', 4, 7, 'Duet')).toEqual({ text: 'お願い @Duet  続き', caret: 10 });
  });
});
