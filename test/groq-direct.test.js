import { describe, it, expect, vi } from 'vitest';
import { GROQ_API_URL, extractGroqKey, createGroqDirectClient } from '../src/lib/groq-direct.js';

const EXEC = 'https://example.invalid/exec';

// fetcher that routes ai-gas (/exec) and Groq by URL and records calls.
function routingFetcher({ keyData, groqContent, groqStatus = 200, keyError = null } = {}) {
  const calls = [];
  const fetcher = vi.fn(async (url, init) => {
    calls.push({ url, init });
    if (url === GROQ_API_URL) {
      return {
        ok: groqStatus === 200, status: groqStatus,
        json: async () => ({ choices: [{ message: { role: 'assistant', content: groqContent } }] }),
      };
    }
    const body = JSON.parse(init.body);
    if (body.action === 'groqKey') {
      if (keyError) throw keyError;
      return { ok: true, status: 200, json: async () => keyData };
    }
    if (body.action === 'register') {
      return { ok: true, status: 200, json: async () => ({ ok: true, id: 'c1', status: 'replied' }) };
    }
    throw new Error(`unexpected ${url} ${body.action}`);
  });
  return { fetcher, calls };
}

function gasCalls(calls, action) {
  return calls.filter((c) => c.url === EXEC && JSON.parse(c.init.body).action === action);
}

describe('extractGroqKey', () => {
  it('reads the key from the groqKey response', () => {
    expect(extractGroqKey({ ok: true, apiKey: 'sk-a' })).toBe('sk-a');
    expect(extractGroqKey({ ok: true, key: 'sk-b' })).toBe('sk-b');
    expect(extractGroqKey({ ok: true, groqApiKey: 'sk-c' })).toBe('sk-c');
  });

  it('returns null when there is no usable key', () => {
    expect(extractGroqKey(null)).toBeNull();
    expect(extractGroqKey(undefined)).toBeNull();
    expect(extractGroqKey({ ok: true })).toBeNull();
    expect(extractGroqKey({ ok: true, apiKey: '' })).toBeNull();
    expect(extractGroqKey({ ok: true, apiKey: 42 })).toBeNull();
  });
});

describe('createGroqDirectClient.chat', () => {
  it('fetches the key once, calls Groq directly, and reuses the key', async () => {
    const { fetcher, calls } = routingFetcher({
      keyData: { ok: true, apiKey: 'sk-test' }, groqContent: '回答文です',
    });
    const client = createGroqDirectClient({ apiUrl: EXEC, sessionToken: 'tok', app: 'ai', fetcher });

    const out = await client.chat({
      model: 'openai/gpt-oss-20b',
      messages: [{ role: 'user', content: '質問' }],
    });
    expect(out).toBe('回答文です');

    // The key request goes to ai-gas with the session token.
    const keyCalls = gasCalls(calls, 'groqKey');
    expect(keyCalls).toHaveLength(1);
    expect(JSON.parse(keyCalls[0].init.body)).toEqual({ action: 'groqKey', sessionToken: 'tok' });
    expect(keyCalls[0].init.headers['Content-Type']).toContain('text/plain');

    // The Groq call carries the key and the given model/messages.
    const groqCalls = calls.filter((c) => c.url === GROQ_API_URL);
    expect(groqCalls).toHaveLength(1);
    expect(groqCalls[0].init.headers.Authorization).toBe('Bearer sk-test');
    expect(JSON.parse(groqCalls[0].init.body)).toEqual({
      model: 'openai/gpt-oss-20b',
      messages: [{ role: 'user', content: '質問' }],
    });

    // Second chat: no second key fetch.
    await client.chat({ model: 'openai/gpt-oss-20b', messages: [{ role: 'user', content: '質問2' }] });
    expect(gasCalls(calls, 'groqKey')).toHaveLength(1);
    expect(calls.filter((c) => c.url === GROQ_API_URL)).toHaveLength(2);

    // The key is never written to web storage.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('throws when the key cannot be fetched, so callers can fall back', async () => {
    const { fetcher } = routingFetcher({ keyError: new Error('HTTP 500') });
    const client = createGroqDirectClient({ apiUrl: EXEC, sessionToken: 'tok', app: 'ai', fetcher });
    await expect(client.chat({ model: 'm', messages: [] })).rejects.toThrow('HTTP 500');
  });

  it('throws when the groqKey response has no key', async () => {
    const { fetcher } = routingFetcher({ keyData: { ok: true } });
    const client = createGroqDirectClient({ apiUrl: EXEC, sessionToken: 'tok', app: 'ai', fetcher });
    await expect(client.chat({ model: 'm', messages: [] })).rejects.toThrow('groq_key_unavailable');
  });

  it('throws on a Groq HTTP error and refetches the key next time', async () => {
    const { fetcher, calls } = routingFetcher({
      keyData: { ok: true, apiKey: 'sk-test' }, groqStatus: 429,
    });
    const client = createGroqDirectClient({ apiUrl: EXEC, sessionToken: 'tok', app: 'ai', fetcher });
    await expect(client.chat({ model: 'm', messages: [] })).rejects.toThrow('groq HTTP 429');
    await expect(client.chat({ model: 'm', messages: [] })).rejects.toThrow('groq HTTP 429');
    // The failed key is dropped, so the second attempt fetched it again.
    expect(gasCalls(calls, 'groqKey')).toHaveLength(2);
  });
});

describe('createGroqDirectClient.register', () => {
  it('posts the register body with app and engine; id only for continuations', async () => {
    const { fetcher, calls } = routingFetcher({});
    const client = createGroqDirectClient({ apiUrl: EXEC, sessionToken: 'tok', app: 'ai', fetcher });

    const saved = await client.register({ model: 'openai/gpt-oss-20b', prompt: '質問', answer: '回答' });
    expect(saved.id).toBe('c1');
    expect(JSON.parse(gasCalls(calls, 'register')[0].init.body)).toEqual({
      action: 'register', sessionToken: 'tok', app: 'ai', engine: 'groq',
      prompt: '質問', answer: '回答', model: 'openai/gpt-oss-20b',
    });

    await client.register({ id: 'c1', model: 'openai/gpt-oss-20b', prompt: '続き', answer: '続きの回答' });
    expect(JSON.parse(gasCalls(calls, 'register')[1].init.body)).toEqual({
      action: 'register', sessionToken: 'tok', app: 'ai', engine: 'groq',
      prompt: '続き', answer: '続きの回答', model: 'openai/gpt-oss-20b', id: 'c1',
    });
  });

  it('register includes kind in the body only when one is given', async () => {
    const { fetcher, calls } = routingFetcher({});
    const client = createGroqDirectClient({ apiUrl: EXEC, sessionToken: 'tok', app: 'ai', fetcher });

    await client.register({ prompt: '質問', answer: '回答', kind: 'translate' });
    expect(JSON.parse(gasCalls(calls, 'register')[0].init.body)).toEqual({
      action: 'register', sessionToken: 'tok', app: 'ai', engine: 'groq',
      prompt: '質問', answer: '回答', kind: 'translate',
    });

    await client.register({ prompt: '質問', answer: '回答' });
    expect(JSON.parse(gasCalls(calls, 'register')[1].init.body)).toEqual({
      action: 'register', sessionToken: 'tok', app: 'ai', engine: 'groq',
      prompt: '質問', answer: '回答',
    });
  });

  it('maps an ok:false response to the server error name', async () => {
    const fetcher = vi.fn(async () => ({
      ok: true, status: 200, json: async () => ({ ok: false, error: 'unauthorized' }),
    }));
    const client = createGroqDirectClient({ apiUrl: EXEC, sessionToken: 'tok', app: 'ai', fetcher });
    await expect(client.register({ prompt: 'p', answer: 'a' })).rejects.toThrow('unauthorized');
  });
});
