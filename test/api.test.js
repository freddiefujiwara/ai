import { describe, it, expect, vi } from 'vitest';
import { postJson, getJson, exchangeSession, shareLogin, issueShareLink, ask, answer, rename, markRead, deleteRequest, listRequests, uploadImage, uploadVideoChunk, uploadVideo, VIDEO_CHUNK_TIMEOUT_MS, VIDEO_FINAL_CHUNK_TIMEOUT_MS } from '../src/lib/api.js';

function okFetcher(data, seen) {
  return vi.fn(async (url, init) => {
    if (seen) seen.push({ url, init });
    return { ok: true, status: 200, json: async () => data };
  });
}

describe('api wrapper', () => {
  it('posts JSON as text/plain (GAS CORS pattern)', async () => {
    const seen = [];
    const data = await postJson({ action: 'ask' }, { apiUrl: 'https://example.invalid/exec', fetcher: okFetcher({ ok: true, id: 'x' }, seen) });
    expect(data.id).toBe('x');
    expect(seen[0].init.headers['Content-Type']).toContain('text/plain');
    expect(JSON.parse(seen[0].init.body)).toEqual({ action: 'ask' });
  });

  it('maps ok:false to an error with the server error name', async () => {
    await expect(
      postJson({ action: 'ask' }, { apiUrl: 'https://example.invalid/exec', fetcher: okFetcher({ ok: false, error: 'unauthorized' }) }),
    ).rejects.toThrow('unauthorized');
  });

  it('treats a definitive HTTP 401 as an auth rejection without retrying', async () => {
    const fetcher = vi.fn(async () => ({ ok: false, status: 401 }));
    await expect(postJson({ action: 'ask' }, { apiUrl: 'https://example.invalid/exec', fetcher }))
      .rejects.toThrow('unauthorized');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('builds GET queries for result/list', async () => {
    const seen = [];
    await getJson({ action: 'list', sessionToken: 'tok' }, { apiUrl: 'https://example.invalid/exec', fetcher: okFetcher({ ok: true, requests: [] }, seen) });
    expect(seen[0].url).toContain('action=list');
    expect(seen[0].url).toContain('sessionToken=tok');
  });

  it('rename and delete send the documented bodies', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, id: 'x', title: 't' }, seen);
    await rename('s', 'x', 'Dummy title', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[0].init.body)).toEqual({ action: 'rename', sessionToken: 's', id: 'x', title: 'Dummy title' });
    await deleteRequest('s', 'x', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[1].init.body)).toEqual({ action: 'delete', sessionToken: 's', id: 'x' });
  });

  it('exchange_session and ask send the documented bodies', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, sessionToken: 's' }, seen);
    await exchangeSession('id-token', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[0].init.body)).toEqual({ action: 'exchange_session', idToken: 'id-token' });
    await ask('s', 'hello', undefined, { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[1].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'hello' });
  });

  it('uploadImage sends the upload body and ask/answer carry attachments', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, attachment: { name: 'a.png', url: 'https://lh3.googleusercontent.com/d/x', fileId: 'x' } }, seen);
    const opts = { apiUrl: 'https://example.invalid/exec', fetcher: f };
    await uploadImage('s', { name: 'a.png', contentType: 'image/png', dataBase64: 'QUJD' }, opts);
    expect(JSON.parse(seen[0].init.body)).toEqual({
      action: 'upload', sessionToken: 's', name: 'a.png', contentType: 'image/png', dataBase64: 'QUJD',
    });
    await ask('s', 'see this', 'instinct', { ...opts, attachments: [{ fileId: 'x' }] });
    expect(JSON.parse(seen[1].init.body)).toEqual({
      action: 'ask', sessionToken: 's', prompt: 'see this', engine: 'instinct', attachments: [{ fileId: 'x' }],
    });
    await answer('s', 'id1', 'more', { ...opts, attachments: [{ fileId: 'y' }] });
    expect(JSON.parse(seen[2].init.body)).toEqual({
      action: 'answer', sessionToken: 's', id: 'id1', text: 'more', attachments: [{ fileId: 'y' }],
    });
    // 添付なしのときは従来どおり attachments を送らない。
    await ask('s', 'plain', undefined, opts);
    expect(JSON.parse(seen[3].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'plain' });
  });

  it('uploadVideoChunk sends the upload_chunk body with a long timeout', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, received: 1, total: 2 }, seen);
    await uploadVideoChunk('s', {
      uploadId: 'up-1', index: 0, total: 2, name: 'c.mp4', contentType: 'video/mp4', dataBase64: 'QUJD',
    }, { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[0].init.body)).toEqual({
      action: 'upload_chunk', sessionToken: 's', uploadId: 'up-1',
      index: 0, total: 2, name: 'c.mp4', contentType: 'video/mp4', dataBase64: 'QUJD',
    });
  });

  it('video chunk timeouts: the final chunk (server-side assembly) gets longer', () => {
    expect(VIDEO_CHUNK_TIMEOUT_MS).toBe(120000);
    expect(VIDEO_FINAL_CHUNK_TIMEOUT_MS).toBe(300000);
    expect(VIDEO_FINAL_CHUNK_TIMEOUT_MS).toBeGreaterThan(VIDEO_CHUNK_TIMEOUT_MS);
  });

  it('uploadVideo lets the final chunk run past the slice timeout', async () => {
    vi.useFakeTimers();
    try {
      const { VIDEO_CHUNK_BYTES } = await import('../src/lib/attachVideo.js');
      const file = new File([new Uint8Array(VIDEO_CHUNK_BYTES + 4)], 'c.mp4', { type: 'video/mp4' });
      let calls = 0;
      const f = vi.fn((url, init) => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, received: 1, total: 2 }) });
        }
        // The final chunk's response never arrives on its own.
        return new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      });
      const p = uploadVideo('s', file, { apiUrl: 'https://example.invalid/exec', fetcher: f, retries: 0 });
      const assertion = expect(p).rejects.toThrow();
      // Past the slice timeout the upload must still be waiting: the
      // final chunk carries the longer assembly timeout.
      await vi.advanceTimersByTimeAsync(VIDEO_CHUNK_TIMEOUT_MS + 1);
      expect(calls).toBe(2);
      let settled = false;
      p.catch(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(VIDEO_FINAL_CHUNK_TIMEOUT_MS);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('uploadVideo slices the file and posts the chunks in order', async () => {
    const seen = [];
    const attachment = { name: 'c.mp4', url: 'https://drive.google.com/file/d/x/view', fileId: 'x', contentType: 'video/mp4' };
    const f = vi.fn(async (url, init) => {
      seen.push({ url, init });
      const last = seen.length === 3;
      return { ok: true, status: 200, json: async () => (last ? { ok: true, attachment } : { ok: true, received: seen.length, total: 3 }) };
    });
    const { VIDEO_CHUNK_BYTES } = await import('../src/lib/attachVideo.js');
    const file = new File([new Uint8Array(VIDEO_CHUNK_BYTES * 2 + 4)], 'c.mp4', { type: 'video/mp4' });
    const progress = [];
    const out = await uploadVideo('s', file, {
      apiUrl: 'https://example.invalid/exec', fetcher: f,
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(out.attachment).toEqual(attachment);
    expect(seen).toHaveLength(3);
    const bodies = seen.map((s) => JSON.parse(s.init.body));
    expect(bodies.map((b) => b.index)).toEqual([0, 1, 2]);
    expect(bodies.every((b) => b.action === 'upload_chunk' && b.total === 3)).toBe(true);
    expect(new Set(bodies.map((b) => b.uploadId)).size).toBe(1);
    expect(progress).toEqual([[1, 3], [2, 3], [3, 3]]);
  });

  it('shareLogin and issueShareLink send the documented bodies', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, sessionToken: 's' }, seen);
    await shareLogin('dummy-share-token', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[0].init.body)).toEqual({ action: 'shareLogin', shareToken: 'dummy-share-token' });
    await issueShareLink('s', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[1].init.body)).toEqual({ action: 'issueShareLink', sessionToken: 's' });
  });

  it('ask sends engine for groq, instinct, muse-slack and dot-slack conversations', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, id: 'x', status: 'replied', engine: 'groq' }, seen);
    await ask('s', 'quick question', 'groq', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[0].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'quick question', engine: 'groq' });
    await ask('s', 'deep request', 'Muse', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[1].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'deep request' });
    await ask('s', 'do this', 'instinct', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[2].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'do this', engine: 'instinct' });
    await ask('s', 'do this too', 'muse-slack', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[3].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'do this too', engine: 'muse-slack' });
    await ask('s', 'hello Dot', 'dot-slack', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[4].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'hello Dot', engine: 'dot-slack' });
  });

  it('ask sends model only for groq, and keeps it out of the request options', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, id: 'x', status: 'replied', engine: 'groq' }, seen);
    await ask('s', 'quick question', 'groq', { apiUrl: 'https://example.invalid/exec', fetcher: f, model: 'openai/gpt-oss-20b' });
    expect(JSON.parse(seen[0].init.body)).toEqual({
      action: 'ask', sessionToken: 's', prompt: 'quick question', engine: 'groq', model: 'openai/gpt-oss-20b',
    });
    // A model named for a Muse ask is not sent (the mail side has no models).
    await ask('s', 'deep request', 'Muse', { apiUrl: 'https://example.invalid/exec', fetcher: f, model: 'openai/gpt-oss-20b' });
    expect(JSON.parse(seen[1].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'deep request' });
  });

  it('ask sends kind when one is given, for either engine', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, id: 'x', status: 'replied' }, seen);
    await ask('s', 'translate this', 'groq', { apiUrl: 'https://example.invalid/exec', fetcher: f, kind: 'translate' });
    expect(JSON.parse(seen[0].init.body)).toEqual({
      action: 'ask', sessionToken: 's', prompt: 'translate this', engine: 'groq', kind: 'translate',
    });
    await ask('s', 'translate this slowly', 'Muse', { apiUrl: 'https://example.invalid/exec', fetcher: f, kind: 'translate' });
    expect(JSON.parse(seen[1].init.body)).toEqual({
      action: 'ask', sessionToken: 's', prompt: 'translate this slowly', kind: 'translate',
    });
    // No kind given (ordinary chat): the field stays out of the body.
    await ask('s', 'ordinary chat', 'Muse', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[2].init.body)).toEqual({ action: 'ask', sessionToken: 's', prompt: 'ordinary chat' });
  });

  it('listRequests adds the kind query parameter only when given', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, requests: [] }, seen);
    await listRequests('tok', { apiUrl: 'https://example.invalid/exec', fetcher: f, kind: 'translate' });
    expect(seen[0].url).toContain('action=list');
    expect(seen[0].url).toContain('kind=translate');
    await listRequests('tok', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(seen[1].url).toContain('action=list');
    expect(seen[1].url).not.toContain('kind=');
  });

  it('answer sends the model when one is given', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, id: 'x', status: 'replied', round: 2 }, seen);
    await answer('s', 'x', 'follow up', { apiUrl: 'https://example.invalid/exec', fetcher: f, model: 'qwen/qwen3.8-27b' });
    expect(JSON.parse(seen[0].init.body)).toEqual({
      action: 'answer', sessionToken: 's', id: 'x', text: 'follow up', model: 'qwen/qwen3.8-27b',
    });
    await answer('s', 'x', 'plain follow up', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[1].init.body)).toEqual({ action: 'answer', sessionToken: 's', id: 'x', text: 'plain follow up' });
  });
});

describe('result collect option', () => {
  it('sends collect=0 only when collect is false', async () => {
    const seen = [];
    const fetcher = async (url) => { seen.push(url); return { ok: true, json: async () => ({ ok: true }) }; };
    const { result } = await import('../src/lib/api.js');
    await result('tok', 'id1', { fetcher, apiUrl: 'https://x.invalid/exec' });
    await result('tok', 'id1', { collect: false, fetcher, apiUrl: 'https://x.invalid/exec' });
    expect(seen[0]).not.toContain('collect=');
    expect(seen[1]).toContain('collect=0');
  });
});

describe('markRead', () => {
  it('sends the mark_read body', async () => {
    const seen = [];
    const f = okFetcher({ ok: true, id: 'x', read_at: '2026-12-10T00:00:00.000Z' }, seen);
    await markRead('s', 'x', { apiUrl: 'https://example.invalid/exec', fetcher: f });
    expect(JSON.parse(seen[0].init.body)).toEqual({ action: 'mark_read', sessionToken: 's', id: 'x' });
  });
});
