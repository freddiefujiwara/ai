import { describe, it, expect } from 'vitest';
import {
  normalizeBase, listPath, threadPath, threadIdFromPath, isThreadId,
  parseRoutePath, parseRouteQuery, buildRouteUrl, engineToParam, parseEngineParam,
  parseShareTokenHash,
} from '../src/lib/route.js';

const PROD = '/muse/';
const STAGING = '/muse/staging/';
const ID = 'abc123-def_456';
const EMPTY = { view: null, threadId: null, engine: null, model: null, from: null, to: null };

describe('normalizeBase / listPath', () => {
  it('keeps a well-formed base and repairs missing slashes', () => {
    expect(normalizeBase(PROD)).toBe('/muse/');
    expect(normalizeBase('/muse')).toBe('/muse/');
    expect(normalizeBase('muse')).toBe('/muse/');
    expect(normalizeBase('')).toBe('/');
    expect(normalizeBase(undefined)).toBe('/');
    expect(listPath(STAGING)).toBe('/muse/staging/');
  });
});

describe('threadPath', () => {
  it('builds a thread URL under each base', () => {
    expect(threadPath(ID, PROD)).toBe(`/muse/${ID}`);
    expect(threadPath(ID, STAGING)).toBe(`/muse/staging/${ID}`);
    expect(threadPath(ID, '/')).toBe(`/${ID}`);
  });

  it('falls back to the list path for a bad id', () => {
    expect(threadPath('', PROD)).toBe('/muse/');
    expect(threadPath('a/b', PROD)).toBe('/muse/');
    expect(threadPath(null, PROD)).toBe('/muse/');
    // reserved view words are not thread ids
    expect(threadPath('list', PROD)).toBe('/muse/');
  });
});

describe('threadIdFromPath', () => {
  it('parses a thread id under each base', () => {
    expect(threadIdFromPath(`/muse/${ID}`, PROD)).toBe(ID);
    expect(threadIdFromPath(`/muse/staging/${ID}`, STAGING)).toBe(ID);
    // a trailing slash is tolerated
    expect(threadIdFromPath(`/muse/${ID}/`, PROD)).toBe(ID);
    // a UUID-shaped id parses as-is
    expect(threadIdFromPath('/muse/123e4567-e89b-12d3-a456-426614174000', PROD)).toBe(
      '123e4567-e89b-12d3-a456-426614174000',
    );
    // engine segments after the id do not hide the id
    expect(threadIdFromPath(`/muse/${ID}/groq/20b`, PROD)).toBe(ID);
  });

  it('returns null for the list path and for other apps', () => {
    expect(threadIdFromPath('/muse/', PROD)).toBeNull();
    expect(threadIdFromPath('/muse', PROD)).toBeNull();
    expect(threadIdFromPath('/other/abc', PROD)).toBeNull();
    expect(threadIdFromPath('/', PROD)).toBeNull();
  });

  it('returns null for view paths and invalid paths', () => {
    expect(threadIdFromPath('/muse/list', PROD)).toBeNull();
    expect(threadIdFromPath('/muse/new/claude', PROD)).toBeNull();
    expect(threadIdFromPath('/muse/translate/auto-en', PROD)).toBeNull();
    expect(threadIdFromPath('/muse/a/b', PROD)).toBeNull();
    expect(threadIdFromPath('/muse/staging/extra', PROD)).toBeNull();
    expect(threadIdFromPath('/muse/a%20b', PROD)).toBeNull();
    expect(threadIdFromPath('/muse/a.b', PROD)).toBeNull();
    expect(threadIdFromPath('/muse/日本語', PROD)).toBeNull();
    expect(threadIdFromPath('', PROD)).toBeNull();
    expect(threadIdFromPath(null, PROD)).toBeNull();
    expect(threadIdFromPath(undefined, PROD)).toBeNull();
  });

  it('round-trips with threadPath', () => {
    expect(threadIdFromPath(threadPath(ID, PROD), PROD)).toBe(ID);
    expect(threadIdFromPath(threadPath(ID, STAGING), STAGING)).toBe(ID);
  });
});

describe('isThreadId', () => {
  it('accepts only one segment of safe characters', () => {
    expect(isThreadId(ID)).toBe(true);
    expect(isThreadId('a/b')).toBe(false);
    expect(isThreadId('')).toBe(false);
    expect(isThreadId(42)).toBe(false);
    expect(isThreadId('list')).toBe(false);
    expect(isThreadId('new')).toBe(false);
    expect(isThreadId('translate')).toBe(false);
    expect(isThreadId('share')).toBe(false);
  });
});

describe('engine param', () => {
  it('maps between the internal values and the URL values', () => {
    expect(engineToParam('Muse')).toBe('muse');
    expect(engineToParam('groq')).toBe('groq');
    expect(engineToParam('instinct')).toBe('instinct');
    expect(engineToParam('muse-slack')).toBe('muse-slack');
    expect(engineToParam(null)).toBe('muse');
    expect(parseEngineParam('muse')).toBe('Muse');
    expect(parseEngineParam('groq')).toBe('groq');
    expect(parseEngineParam('instinct')).toBe('instinct');
    expect(parseEngineParam('muse-slack')).toBe('muse-slack');
    expect(parseEngineParam('dot-slack')).toBe('dot-slack');
    expect(parseEngineParam('Muse')).toBeNull();
    expect(parseEngineParam('other')).toBeNull();
    expect(parseEngineParam(null)).toBeNull();
  });

  it('still reads the legacy claude spelling (paths and old queries)', () => {
    expect(parseEngineParam('claude')).toBe('Muse');
  });
});

describe('parseRoutePath', () => {
  it('reads the bare base as no specific state', () => {
    expect(parseRoutePath('/ai/', '/ai/')).toEqual(EMPTY);
    expect(parseRoutePath('/ai/staging/', '/ai/staging/')).toEqual(EMPTY);
    expect(parseRoutePath('/other/', '/ai/')).toEqual(EMPTY);
    expect(parseRoutePath(null, '/ai/')).toEqual(EMPTY);
  });

  it('reads the new paths; the removed /ai/list reads as no route', () => {
    expect(parseRoutePath('/ai/list', '/ai/')).toEqual(EMPTY);
    expect(parseRoutePath('/ai/new', '/ai/')).toEqual({ ...EMPTY, view: 'new' });
    expect(parseRoutePath('/ai/new/muse', '/ai/')).toEqual({
      ...EMPTY, view: 'new', engine: 'Muse',
    });
    // the legacy claude segment reads the same way
    expect(parseRoutePath('/ai/new/claude', '/ai/')).toEqual({
      ...EMPTY, view: 'new', engine: 'Muse',
    });
    expect(parseRoutePath('/ai/new/groq/20b', '/ai/')).toEqual({
      ...EMPTY, view: 'new', engine: 'groq', model: 'openai/gpt-oss-20b',
    });
    expect(parseRoutePath('/ai/staging/new/groq/qwen', '/ai/staging/')).toEqual({
      ...EMPTY, view: 'new', engine: 'groq', model: 'qwen/qwen3.8-27b',
    });
  });

  it('reads the translate path with the language pair and the engine', () => {
    expect(parseRoutePath('/ai/translate/auto-en', '/ai/')).toEqual({
      ...EMPTY, view: 'translate', from: 'auto', to: 'en',
    });
    expect(parseRoutePath('/ai/translate/ja-zh/muse', '/ai/')).toEqual({
      ...EMPTY, view: 'translate', from: 'ja', to: 'zh', engine: 'Muse',
    });
    // the legacy claude segment reads the same way
    expect(parseRoutePath('/ai/translate/ja-zh/claude', '/ai/')).toEqual({
      ...EMPTY, view: 'translate', from: 'ja', to: 'zh', engine: 'Muse',
    });
    expect(parseRoutePath('/ai/translate/zh-ja/groq/120b', '/ai/')).toEqual({
      ...EMPTY, view: 'translate', from: 'zh', to: 'ja', engine: 'groq', model: 'openai/gpt-oss-120b',
    });
    // the pair may be omitted (defaults are the caller's business)
    expect(parseRoutePath('/ai/translate', '/ai/')).toEqual({ ...EMPTY, view: 'translate' });
    expect(parseRoutePath('/ai/translate/groq', '/ai/')).toEqual({
      ...EMPTY, view: 'translate', engine: 'groq',
    });
  });

  it('reads a thread path with optional engine segments', () => {
    expect(parseRoutePath(`/ai/${ID}`, '/ai/')).toEqual({ ...EMPTY, threadId: ID });
    expect(parseRoutePath(`/ai/${ID}/muse`, '/ai/')).toEqual({
      ...EMPTY, threadId: ID, engine: 'Muse',
    });
    // the legacy claude segment reads the same way
    expect(parseRoutePath(`/ai/${ID}/claude`, '/ai/')).toEqual({
      ...EMPTY, threadId: ID, engine: 'Muse',
    });
    expect(parseRoutePath(`/ai/${ID}/groq/qwen`, '/ai/')).toEqual({
      ...EMPTY, threadId: ID, engine: 'groq', model: 'qwen/qwen3.8-27b',
    });
  });

  it('falls back to nulls for unknown model keys and malformed tails', () => {
    // unknown model key: engine stands, model is null (caller defaults it)
    expect(parseRoutePath('/ai/new/groq/999b', '/ai/')).toEqual({
      ...EMPTY, view: 'new', engine: 'groq', model: null,
    });
    expect(parseRoutePath('/ai/list/extra', '/ai/')).toEqual(EMPTY);
    expect(parseRoutePath('/ai/new/muse/20b', '/ai/')).toEqual(EMPTY);
    expect(parseRoutePath('/ai/new/claude/20b', '/ai/')).toEqual(EMPTY);
    expect(parseRoutePath('/ai/translate/fr-en', '/ai/')).toEqual({
      ...EMPTY, view: 'translate',
    });
    expect(parseRoutePath('/ai/translate/auto-auto', '/ai/')).toEqual({
      ...EMPTY, view: 'translate',
    });
  });
});

describe('buildRouteUrl', () => {
  it('builds the translate URL as a path with every selection', () => {
    expect(buildRouteUrl({
      base: '/ai/', view: 'translate', engine: 'groq',
      model: 'openai/gpt-oss-20b', from: 'ja', to: 'zh',
    })).toBe('/ai/translate/ja-zh/groq/20b');
    expect(buildRouteUrl({
      base: '/ai/', view: 'translate', engine: 'Muse', from: 'auto', to: 'en',
    })).toBe('/ai/translate/auto-en/muse');
    expect(buildRouteUrl({
      base: '/ai/', view: 'translate', engine: 'instinct', from: 'ja', to: 'en',
    })).toBe('/ai/translate/ja-en/instinct');
    expect(parseRoutePath('/ai/translate/ja-en/instinct', '/ai/')).toEqual({
      ...EMPTY, view: 'translate', from: 'ja', to: 'en', engine: 'instinct',
    });
  });

  it('fills defaults for the translate view', () => {
    expect(buildRouteUrl({ base: '/ai/', view: 'translate', engine: 'groq' }))
      .toBe('/ai/translate/auto-en/groq/120b');
    // no view at all is the translate screen (bare /ai/)
    expect(buildRouteUrl({ base: '/ai/' }))
      .toBe('/ai/translate/auto-en/muse');
  });

  it('builds the new URLs as paths', () => {
    expect(buildRouteUrl({ base: '/ai/', view: 'list', engine: 'groq', from: 'ja' }))
      .not.toContain('list');
    expect(buildRouteUrl({
      base: '/ai/', view: 'new', engine: 'Muse', model: 'openai/gpt-oss-20b',
    })).toBe('/ai/new/muse');
    expect(buildRouteUrl({
      base: '/ai/', view: 'new', engine: 'groq', model: 'bad-model',
    })).toBe('/ai/new/groq/120b');
    expect(buildRouteUrl({
      base: '/ai/staging/', view: 'new', engine: 'groq', model: 'qwen/qwen3.8-27b',
    })).toBe('/ai/staging/new/groq/qwen');
    expect(buildRouteUrl({ base: '/ai/', view: 'new', engine: 'instinct' }))
      .toBe('/ai/new/instinct');
    expect(parseRoutePath('/ai/new/instinct', '/ai/')).toEqual({
      ...EMPTY, view: 'new', engine: 'instinct',
    });
    expect(buildRouteUrl({ base: '/ai/', view: 'new', engine: 'muse-slack' }))
      .toBe('/ai/new/muse-slack');
    expect(parseRoutePath('/ai/new/muse-slack', '/ai/')).toEqual({
      ...EMPTY, view: 'new', engine: 'muse-slack',
    });
    expect(buildRouteUrl({
      base: '/ai/', view: 'translate', engine: 'muse-slack', from: 'ja', to: 'en',
    })).toBe('/ai/translate/ja-en/muse-slack');
    expect(buildRouteUrl({ base: '/ai/', view: 'new', engine: 'dot-slack' })).toBe('/ai/new/dot-slack');
    expect(parseRoutePath('/ai/translate/ja-en/dot-slack', '/ai/')).toMatchObject({ view: 'translate', engine: 'dot-slack' });
  });

  it('builds a thread URL from the path plus the engine segments', () => {
    expect(buildRouteUrl({ base: '/ai/', threadId: ID, engine: 'Muse' }))
      .toBe(`/ai/${ID}/muse`);
    expect(buildRouteUrl({
      base: '/ai/staging/', threadId: ID, engine: 'groq', model: 'qwen/qwen3.8-27b',
    })).toBe(`/ai/staging/${ID}/groq/qwen`);
    expect(buildRouteUrl({ base: '/ai/', threadId: ID, engine: 'instinct' }))
      .toBe(`/ai/${ID}/instinct`);
    expect(parseRoutePath(`/ai/${ID}/instinct`, '/ai/')).toEqual({
      ...EMPTY, threadId: ID, engine: 'instinct',
    });
  });

  it('round-trips with parseRoutePath', () => {
    const cases = [
      { view: 'translate', engine: 'groq', model: 'openai/gpt-oss-20b', from: 'ja', to: 'zh' },
      { view: 'translate', engine: 'Muse', model: null, from: 'auto', to: 'en' },
      { view: 'new', engine: 'groq', model: 'qwen/qwen3.8-27b', from: null, to: null },
      { view: 'new', engine: 'Muse', model: null, from: null, to: null },
    ];
    for (const c of cases) {
      const url = buildRouteUrl({ base: '/ai/', ...c });
      expect(parseRoutePath(url, '/ai/')).toEqual({ ...c, threadId: null });
    }
    const threadUrl = buildRouteUrl({
      base: '/ai/', threadId: ID, engine: 'groq', model: 'openai/gpt-oss-120b',
    });
    expect(parseRoutePath(threadUrl, '/ai/')).toEqual({
      view: null, threadId: ID, engine: 'groq', model: 'openai/gpt-oss-120b', from: null, to: null,
    });
  });
});

describe('parseShareTokenHash (temporary access link)', () => {
  it('reads the token from the #share= hash fragment', () => {
    expect(parseShareTokenHash('#share=dummy-share-token')).toBe('dummy-share-token');
    expect(parseShareTokenHash('#share=dummy%2Ftoken%2Bpart')).toBe('dummy/token+part');
    // A literal + stays a + (not decoded as a space).
    expect(parseShareTokenHash('#share=dummy+token')).toBe('dummy+token');
  });

  it('returns null when there is no share fragment', () => {
    expect(parseShareTokenHash('')).toBeNull();
    expect(parseShareTokenHash('#other=value')).toBeNull();
    expect(parseShareTokenHash(null)).toBeNull();
    expect(parseShareTokenHash(undefined)).toBeNull();
  });

  it('returns an empty string for a present but unreadable token', () => {
    expect(parseShareTokenHash('#share=')).toBe('');
    expect(parseShareTokenHash('#share')).toBe('');
    expect(parseShareTokenHash('#share=%E0%A4%A')).toBe('');
  });
});

describe('parseRouteQuery (legacy PR #21 query form, read-only)', () => {
  it('reads the view and the selections', () => {
    expect(parseRouteQuery('?v=list').view).toBeNull();
    expect(parseRouteQuery('?v=new&e=groq&m=openai%2Fgpt-oss-20b')).toEqual({
      view: 'new', engine: 'groq', model: 'openai/gpt-oss-20b', from: null, to: null,
    });
    expect(parseRouteQuery('?v=translate&e=claude&from=ja&to=zh')).toEqual({
      view: 'translate', engine: 'Muse', model: null, from: 'ja', to: 'zh',
    });
    expect(parseRouteQuery('?from=auto&to=en')).toEqual({
      view: null, engine: null, model: null, from: 'auto', to: 'en',
    });
  });

  it('returns nulls for missing or invalid values', () => {
    const empty = { view: null, engine: null, model: null, from: null, to: null };
    expect(parseRouteQuery('')).toEqual(empty);
    expect(parseRouteQuery('?v=thread&e=x&m=llama&from=fr&to=auto')).toEqual(empty);
    expect(parseRouteQuery('?rv=123')).toEqual(empty);
    expect(parseRouteQuery(null)).toEqual(empty);
    expect(parseRouteQuery(undefined)).toEqual(empty);
  });

  it('accepts a URLSearchParams instance', () => {
    expect(parseRouteQuery(new URLSearchParams('v=new')).view).toBe('new');
  });
});
