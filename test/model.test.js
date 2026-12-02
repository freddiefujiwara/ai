import { describe, it, expect } from 'vitest';
import {
  GROQ_MODELS, DEFAULT_GROQ_MODEL, GROQ_MODEL_PREF_KEY,
  normalizeGroqModel, loadGroqModelPref, saveGroqModelPref,
  groqModelToKey, groqModelFromKey,
} from '../src/lib/model.js';

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

describe('groq model list', () => {
  it('offers a few models with the current default first', () => {
    expect(GROQ_MODELS.length).toBeGreaterThanOrEqual(2);
    expect(GROQ_MODELS[0].value).toBe(DEFAULT_GROQ_MODEL);
    expect(DEFAULT_GROQ_MODEL).toBe('openai/gpt-oss-120b');
    for (const m of GROQ_MODELS) {
      expect(typeof m.value).toBe('string');
      expect(m.label.length).toBeGreaterThan(0);
    }
  });

  it('normalizes unknown values to the default', () => {
    expect(normalizeGroqModel('openai/gpt-oss-20b')).toBe('openai/gpt-oss-20b');
    expect(normalizeGroqModel('acme/not-a-model')).toBe(DEFAULT_GROQ_MODEL);
    expect(normalizeGroqModel(undefined)).toBe(DEFAULT_GROQ_MODEL);
    expect(normalizeGroqModel(null)).toBe(DEFAULT_GROQ_MODEL);
  });
});

describe('groq model URL keys', () => {
  it('converts between model ids and short keys', () => {
    expect(groqModelToKey('openai/gpt-oss-120b')).toBe('120b');
    expect(groqModelToKey('openai/gpt-oss-20b')).toBe('20b');
    expect(groqModelToKey('qwen/qwen3.8-27b')).toBe('qwen');
    expect(groqModelFromKey('120b')).toBe('openai/gpt-oss-120b');
    expect(groqModelFromKey('20b')).toBe('openai/gpt-oss-20b');
    expect(groqModelFromKey('qwen')).toBe('qwen/qwen3.8-27b');
  });

  it('round-trips every offered model', () => {
    for (const m of GROQ_MODELS) {
      expect(groqModelFromKey(groqModelToKey(m.value))).toBe(m.value);
    }
  });

  it('falls back for unknown values', () => {
    expect(groqModelToKey('acme/not-a-model')).toBe('120b');
    expect(groqModelToKey(undefined)).toBe('120b');
    expect(groqModelFromKey('999b')).toBeNull();
    expect(groqModelFromKey('')).toBeNull();
    expect(groqModelFromKey(null)).toBeNull();
  });
});

describe('groq model preference', () => {
  it('defaults when nothing is stored', () => {
    expect(loadGroqModelPref(fakeStorage())).toBe(DEFAULT_GROQ_MODEL);
  });

  it('round-trips a stored model and normalizes junk to the default', () => {
    const s = fakeStorage();
    saveGroqModelPref('qwen/qwen3.8-27b', s);
    expect(s.map.get(GROQ_MODEL_PREF_KEY)).toBe('qwen/qwen3.8-27b');
    expect(loadGroqModelPref(s)).toBe('qwen/qwen3.8-27b');
    saveGroqModelPref('something-else', s);
    expect(loadGroqModelPref(s)).toBe(DEFAULT_GROQ_MODEL);
  });

  it('survives a throwing storage', () => {
    const broken = {
      getItem() { throw new Error('nope'); },
      setItem() { throw new Error('nope'); },
    };
    expect(loadGroqModelPref(broken)).toBe(DEFAULT_GROQ_MODEL);
    expect(() => saveGroqModelPref('openai/gpt-oss-20b', broken)).not.toThrow();
  });
});
