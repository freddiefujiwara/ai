import { describe, it, expect } from 'vitest';
import {
  TRANSLATE_LANGS,
  TRANSLATE_SOURCE_AUTO,
  TRANSLATE_MARKER,
  normalizeTranslateLang,
  translateLangLabel,
  detectLang,
  buildTranslateRequest,
  isTranslateRequest,
  extractOriginalText,
  parseTranslateRequest,
  translateSnippet,
} from '../src/lib/translate.js';

describe('translate languages', () => {
  it('offers Japanese, English and Chinese', () => {
    expect(TRANSLATE_LANGS.map((l) => l.value)).toEqual(['ja', 'en', 'zh']);
    expect(TRANSLATE_LANGS.map((l) => l.label)).toEqual(['日本語', '英語', '中国語']);
    expect(translateLangLabel('zh')).toBe('中国語');
    expect(translateLangLabel('bogus')).toBe('');
  });

  it('normalizes unknown languages to the fallback', () => {
    expect(normalizeTranslateLang('ja')).toBe('ja');
    expect(normalizeTranslateLang('fr')).toBe('en');
    expect(normalizeTranslateLang('fr', 'ja')).toBe('ja');
    expect(normalizeTranslateLang(undefined)).toBe('en');
  });
});

describe('detectLang', () => {
  it('detects Japanese from kana', () => {
    expect(detectLang('これはテストです。')).toBe('ja');
    expect(detectLang('東京は日本の首都です')).toBe('ja');
  });

  it('detects Chinese from hanzi without kana', () => {
    expect(detectLang('这是需要翻译的文章。')).toBe('zh');
  });

  it('detects English from latin letters', () => {
    expect(detectLang('Hello, world.')).toBe('en');
  });

  it('returns null when nothing can be detected', () => {
    expect(detectLang('12345')).toBeNull();
    expect(detectLang('')).toBeNull();
    expect(detectLang(null)).toBeNull();
  });
});

describe('buildTranslateRequest', () => {
  it('auto source asks the engine to detect the language and return only the translation', () => {
    const req = buildTranslateRequest('Hello, world.', { target: 'ja' });
    expect(req).toContain('言語を自動判定して日本語に翻訳してください');
    expect(req).toContain('訳文のみを返してください');
    expect(req.endsWith('\n\nHello, world.')).toBe(true);
    expect(isTranslateRequest(req)).toBe(true);
  });

  it('defaults to auto source and English target', () => {
    const req = buildTranslateRequest('こんにちは');
    expect(req).toContain('自動判定して英語に翻訳してください');
  });

  it('fixed source names both languages in the instruction', () => {
    const req = buildTranslateRequest('これはテストです。', { source: 'ja', target: 'zh' });
    expect(req).toContain('次の日本語の文章を中国語に翻訳してください');
    expect(req).not.toContain('自動判定');
    expect(buildTranslateRequest('Hello.', { source: 'en', target: 'ja' }))
      .toContain('次の英語の文章を日本語に翻訳してください');
  });
});

describe('extractOriginalText', () => {
  it('round-trips the original text out of a built request', () => {
    const original = '翻訳してほしい文章です。\n二行目もあります。';
    expect(extractOriginalText(buildTranslateRequest(original, { target: 'zh' }))).toBe(original);
    expect(extractOriginalText(buildTranslateRequest(original, { source: 'ja', target: 'en' }))).toBe(original);
  });

  it('leaves ordinary text untouched', () => {
    expect(extractOriginalText('普通の依頼文です')).toBe('普通の依頼文です');
    expect(extractOriginalText('')).toBe('');
    expect(isTranslateRequest('普通の依頼文です')).toBe(false);
    expect(isTranslateRequest(null)).toBe(false);
  });

  it('keeps a marker-only text as-is when there is no body separator', () => {
    const text = `${TRANSLATE_MARKER}区切りの無い文`;
    expect(extractOriginalText(text)).toBe(text);
  });
});

describe('parseTranslateRequest', () => {
  it('reads the language pair and the original out of a fixed-source request', () => {
    const req = buildTranslateRequest('これはテストです。', { source: 'ja', target: 'zh' });
    expect(parseTranslateRequest(req)).toEqual({
      source: 'ja', target: 'zh', original: 'これはテストです。',
    });
    const req2 = buildTranslateRequest('Hello.', { source: 'en', target: 'ja' });
    expect(parseTranslateRequest(req2)).toEqual({
      source: 'en', target: 'ja', original: 'Hello.',
    });
  });

  it('reports an auto source as TRANSLATE_SOURCE_AUTO', () => {
    const req = buildTranslateRequest('Hello, world.', { target: 'ja' });
    const parsed = parseTranslateRequest(req);
    expect(parsed.source).toBe(TRANSLATE_SOURCE_AUTO);
    expect(parsed.target).toBe('ja');
    expect(parsed.original).toBe('Hello, world.');
  });

  it('returns null for non-translate text and for a marker without a known instruction', () => {
    expect(parseTranslateRequest('普通の依頼文です')).toBeNull();
    expect(parseTranslateRequest(null)).toBeNull();
    expect(parseTranslateRequest(`${TRANSLATE_MARKER}想定外の指示文です\n\n本文`)).toBeNull();
  });
});

describe('translateSnippet', () => {
  it('flattens whitespace and keeps short text as-is', () => {
    expect(translateSnippet('一行目\n二行目   続き')).toBe('一行目 二行目 続き');
    expect(translateSnippet('')).toBe('');
    expect(translateSnippet(null)).toBe('');
  });

  it('truncates long text with an ellipsis', () => {
    const long = 'あ'.repeat(100);
    const snip = translateSnippet(long, 10);
    expect(snip).toBe(`${'あ'.repeat(10)}…`);
  });
});
