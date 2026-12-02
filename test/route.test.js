import { describe, it, expect } from 'vitest';
import {
  normalizeBase, listPath, threadPath, threadIdFromPath, isThreadId,
  parseRouteQuery, buildRouteUrl, engineToParam, parseEngineParam,
} from '../src/lib/route.js';

const PROD = '/muse/';
const STAGING = '/muse/staging/';
const ID = 'abc123-def_456';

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
  });

  it('returns null for the list path and for other apps', () => {
    expect(threadIdFromPath('/muse/', PROD)).toBeNull();
    expect(threadIdFromPath('/muse', PROD)).toBeNull();
    expect(threadIdFromPath('/other/abc', PROD)).toBeNull();
    expect(threadIdFromPath('/', PROD)).toBeNull();
  });

  it('returns null for multi-segment or invalid-character paths', () => {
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
  });
});

describe('engine param', () => {
  it('maps between the internal values and the URL values', () => {
    expect(engineToParam('Muse')).toBe('claude');
    expect(engineToParam('groq')).toBe('groq');
    expect(engineToParam(null)).toBe('claude');
    expect(parseEngineParam('claude')).toBe('Muse');
    expect(parseEngineParam('groq')).toBe('groq');
    expect(parseEngineParam('Muse')).toBeNull();
    expect(parseEngineParam('other')).toBeNull();
    expect(parseEngineParam(null)).toBeNull();
  });
});

describe('parseRouteQuery', () => {
  it('reads the view and the selections', () => {
    expect(parseRouteQuery('?v=list')).toEqual({
      view: 'list', engine: null, model: null, from: null, to: null,
    });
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
    expect(parseRouteQuery(null)).toEqual(empty);
    expect(parseRouteQuery(undefined)).toEqual(empty);
  });

  it('accepts a URLSearchParams instance', () => {
    expect(parseRouteQuery(new URLSearchParams('v=list')).view).toBe('list');
  });
});

describe('buildRouteUrl', () => {
  it('builds the translate URL with every selection', () => {
    expect(buildRouteUrl({
      base: '/ai/', view: 'translate', engine: 'groq',
      model: 'openai/gpt-oss-20b', from: 'ja', to: 'zh',
    })).toBe('/ai/?v=translate&e=groq&m=openai%2Fgpt-oss-20b&from=ja&to=zh');
  });

  it('fills defaults for the translate view', () => {
    expect(buildRouteUrl({ base: '/ai/', view: 'translate', engine: 'groq' }))
      .toBe('/ai/?v=translate&e=groq&m=openai%2Fgpt-oss-120b&from=auto&to=en');
    // no view at all is the translate screen (bare /ai/)
    expect(buildRouteUrl({ base: '/ai/' }))
      .toBe('/ai/?v=translate&e=claude&from=auto&to=en');
  });

  it('omits the model unless the engine is groq', () => {
    expect(buildRouteUrl({
      base: '/ai/', view: 'new', engine: 'Muse', model: 'openai/gpt-oss-20b',
    })).toBe('/ai/?v=new&e=claude');
    expect(buildRouteUrl({
      base: '/ai/', view: 'new', engine: 'groq', model: 'bad-model',
    })).toBe('/ai/?v=new&e=groq&m=openai%2Fgpt-oss-120b');
  });

  it('builds the list URL with only v=list', () => {
    expect(buildRouteUrl({ base: '/ai/', view: 'list', engine: 'groq', from: 'ja' }))
      .toBe('/ai/?v=list');
  });

  it('builds a thread URL from the path plus the engine/model', () => {
    expect(buildRouteUrl({ base: '/ai/', threadId: ID, engine: 'Muse' }))
      .toBe(`/ai/${ID}?e=claude`);
    expect(buildRouteUrl({
      base: '/ai/staging/', threadId: ID, engine: 'groq', model: 'qwen/qwen3.8-27b',
    })).toBe(`/ai/staging/${ID}?e=groq&m=qwen%2Fqwen3.8-27b`);
  });

  it('round-trips with parseRouteQuery', () => {
    const url = buildRouteUrl({
      base: '/ai/', view: 'translate', engine: 'Muse', from: 'zh', to: 'ja',
    });
    expect(parseRouteQuery(url.slice(url.indexOf('?')))).toEqual({
      view: 'translate', engine: 'Muse', model: null, from: 'zh', to: 'ja',
    });
  });
});
