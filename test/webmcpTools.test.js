import { describe, it, expect, vi } from 'vitest';
import { createWebMcpTools } from '../src/webmcpTools.js';
import { buildTranslateRequest } from '../src/lib/translate.js';

const requests = [
  { id: 'r1', engine: 'groq', status: 'replied', round: 1, created_at: '2026-12-18T01:00:00.000Z', last_activity_at: '2026-12-18T02:00:00.000Z', title: '', preview: '夕飯の献立を考えて', last_reply_id: 'm2' },
  { id: 'r2', engine: 'instinct', status: 'pending', round: 1, created_at: '2026-12-17T01:00:00.000Z', title: 'サーバー', preview: 'ze の再起動' },
  { id: 'r3', status: 'replied', round: 2, created_at: '2026-12-16T01:00:00.000Z', title: '', preview: 'Hello' },
  { id: 'r1', status: 'replied', preview: 'duplicate' },
];

function setup({ session = { token: 'tok' }, seen = { r3: { repliedRound: 2 } }, api = {} } = {}) {
  const fakeApi = {
    listRequests: vi.fn(async () => ({ ok: true, requests })),
    searchRequests: vi.fn(async () => ({ ok: true, requests: [{ ...requests[1], matches: 2, snippet: '…再起動しました…' }] })),
    result: vi.fn(async () => ({
      ok: true, id: 'r1', status: 'replied', engine: 'groq', title: '献立',
      messages: [
        { round: 1, direction: 'in', text: 'x'.repeat(5000), at: '2026-12-18T02:00:00.000Z', attachments: [{ name: 'a.png', url: 'https://example.invalid/a' }] },
        { round: 1, direction: 'out', text: '夕飯の献立を考えて', at: '2026-12-18T01:00:00.000Z' },
      ],
    })),
    ask: vi.fn(async () => ({ ok: true, id: 'new1', status: 'pending' })),
    answer: vi.fn(async () => ({ ok: true, id: 'r1', status: 'pending' })),
    deleteRequest: vi.fn(async () => ({ ok: true, id: 'r1' })),
    ...api,
  };
  const fakeGroupApi = {
    createGroup: vi.fn(async () => ({ ok: true, group: { id: 'g1' } })),
    sendGroup: vi.fn(async () => ({ ok: true, message: { id: 'gm1' } })),
  };
  const onChange = vi.fn();
  const tools = createWebMcpTools({ getSession: () => session, getSeen: () => seen, api: fakeApi, groupApi: fakeGroupApi, onChange });
  const tool = (name) => tools.find((t) => t.name === name);
  return { tools, tool, fakeApi, fakeGroupApi, onChange };
}

describe('WebMCP tools', () => {
  it('builds four read-only tools plus post and delete with object schemas', () => {
    const { tools, tool } = setup();
    expect(tools.map((t) => t.name)).toEqual(['list_conversations', 'search_conversations', 'get_conversation', 'list_translations', 'post_message', 'delete_conversation']);
    for (const t of tools.slice(0, 4)) {
      expect(t.annotations).toEqual({ readOnlyHint: true, untrustedContentHint: true });
    }
    expect(tool('post_message').annotations).toEqual({ readOnlyHint: false, untrustedContentHint: true });
    expect(tool('delete_conversation').annotations).toEqual({ readOnlyHint: false, destructiveHint: true, untrustedContentHint: true });
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object');
      expect(typeof t.description).toBe('string');
      expect(typeof t.execute).toBe('function');
    }
  });

  it('returns an error without a session and calls no API', async () => {
    const { tools, fakeApi, fakeGroupApi } = setup({ session: null });
    for (const t of tools) {
      expect((await t.execute({ id: 'r1', query: 'x', text: 'hi', conversation_id: 'r1' })).error).toMatch(/Not signed in/);
    }
    expect(fakeApi.listRequests).not.toHaveBeenCalled();
    expect(fakeApi.searchRequests).not.toHaveBeenCalled();
    expect(fakeApi.result).not.toHaveBeenCalled();
    expect(fakeApi.ask).not.toHaveBeenCalled();
    expect(fakeApi.deleteRequest).not.toHaveBeenCalled();
    expect(fakeGroupApi.sendGroup).not.toHaveBeenCalled();
    expect((await setup({ session: { token: '' } }).tool('list_conversations').execute()).error).toMatch(/Not signed in/);
  });

  it('list_conversations summarizes, filters and limits the list', async () => {
    const { tool, fakeApi } = setup();
    const all = await tool('list_conversations').execute();
    expect(fakeApi.listRequests).toHaveBeenCalledWith('tok');
    expect(all.total).toBe(3);
    expect(all.conversations[0]).toEqual({
      id: 'r1', title: '夕飯の献立を考えて', engine: 'Groq', status: 'replied', status_label: '返信あり',
      unread: true, created_at: '2026-12-18T01:00:00.000Z', last_activity_at: '2026-12-18T02:00:00.000Z',
    });
    expect(all.conversations[1]).toMatchObject({ id: 'r2', title: 'サーバー', engine: 'Instinct', status: 'pending', unread: false, last_activity_at: null });
    expect(all.conversations[2]).toMatchObject({ id: 'r3', engine: 'Muse', unread: false });
    expect((await tool('list_conversations').execute({ query: '再起動' })).conversations.map((c) => c.id)).toEqual(['r2']);
    expect((await tool('list_conversations').execute({ unread_only: true })).conversations.map((c) => c.id)).toEqual(['r1']);
    expect((await tool('list_conversations').execute({ limit: 1 })).conversations).toHaveLength(1);
    expect((await tool('list_conversations').execute({ limit: 0 })).conversations).toHaveLength(3);
  });

  it('list_conversations works without a seen map', async () => {
    const tools = createWebMcpTools({ getSession: () => ({ token: 'tok' }), getSeen: () => null, api: { listRequests: async () => ({ requests }) } });
    const out = await tools[0].execute({});
    expect(out.conversations.filter((c) => c.unread).map((c) => c.id)).toEqual(['r1', 'r3']);
    const noSeen = createWebMcpTools({ getSession: () => ({ token: 'tok' }), api: { listRequests: async () => ({}) } });
    expect(await noSeen[0].execute()).toEqual({ total: 0, conversations: [] });
  });

  it('search_conversations searches message bodies and keeps the snippet', async () => {
    const { tool, fakeApi } = setup();
    const out = await tool('search_conversations').execute({ query: ' 再起動 ' });
    expect(fakeApi.searchRequests).toHaveBeenCalledWith('tok', '再起動');
    expect(out).toEqual({
      query: '再起動',
      total: 1,
      conversations: [{ id: 'r2', title: 'サーバー', engine: 'Instinct', status: 'pending', last_activity_at: null, snippet: '…再起動しました…', matches: 2 }],
    });
    expect((await tool('search_conversations').execute({})).error).toMatch(/query/);
    const bare = setup({ api: { searchRequests: async () => ({ ok: true, requests: [{ id: 'z' }, null] }) } });
    expect((await bare.tool('search_conversations').execute({ query: 'a', limit: 5 })).conversations).toEqual([
      { id: 'z', title: '会話', engine: 'Muse', status: 'pending', last_activity_at: null },
    ]);
    const empty = setup({ api: { searchRequests: async () => ({ ok: true }) } });
    expect((await empty.tool('search_conversations').execute({ query: 'a' })).total).toBe(0);
  });

  it('get_conversation reads stored messages in order without collecting or marking read', async () => {
    const { tool, fakeApi } = setup();
    const out = await tool('get_conversation').execute({ id: ' r1 ' });
    expect(fakeApi.result).toHaveBeenCalledWith('tok', 'r1', { collect: false });
    expect(out.title).toBe('献立');
    expect(out.engine).toBe('Groq');
    expect(out.status).toBe('replied');
    expect(out.message_count).toBe(2);
    expect(out.messages[0]).toEqual({ role: 'user', round: 1, at: '2026-12-18T01:00:00.000Z', text: '夕飯の献立を考えて' });
    expect(out.messages[1].role).toBe('assistant');
    expect(out.messages[1].text).toHaveLength(4001);
    expect(out.messages[1].attachments).toEqual(['a.png']);
    const last = await tool('get_conversation').execute({ id: 'r1', max_messages: 1 });
    expect(last.messages.map((m) => m.role)).toEqual(['assistant']);
    expect((await tool('get_conversation').execute({})).error).toMatch(/id is required/);
    const odd = setup({ api: { result: async () => ({ ok: true, messages: [{ direction: 'out', text: 'hi', attachments: [{ url: 'https://example.invalid/f' }] }] }) } });
    expect(await odd.tool('get_conversation').execute({ id: 'q' })).toEqual({
      id: 'q', title: '', engine: 'Muse', status: '', message_count: 1,
      messages: [{ role: 'user', round: 1, at: null, text: 'hi', attachments: ['file'] }],
    });
  });

  it('list_translations lists translate requests only', async () => {
    const preview = buildTranslateRequest('おはよう', { target: 'en' });
    const fixed = buildTranslateRequest('good night', { source: 'en', target: 'zh' });
    const listRequests = vi.fn(async () => ({ ok: true, requests: [
      { id: 't1', status: 'replied', created_at: '2026-12-18T00:00:00.000Z', preview },
      { id: 't2', status: 'pending', preview: fixed },
      { id: 'c1', status: 'replied', preview: '普通の会話' },
      { id: 't3', status: 'replied', preview: '【翻訳依頼】形が違う' },
    ] }));
    const { tool } = setup({ api: { listRequests } });
    const out = await tool('list_translations').execute();
    expect(listRequests).toHaveBeenCalledWith('tok', { kind: 'translate' });
    expect(out.translations).toEqual([
      { id: 't1', source: 'auto', target: 'en', status: 'replied', created_at: '2026-12-18T00:00:00.000Z', original: 'おはよう' },
      { id: 't2', source: 'en', target: 'zh', status: 'pending', created_at: null, original: 'good night' },
      { id: 't3', source: null, target: null, status: 'replied', created_at: null, original: '' },
    ]);
    expect((await tool('list_translations').execute({ limit: 1 })).translations).toHaveLength(1);
  });

  it('turns API failures into error objects', async () => {
    const unauthorized = async () => { throw new Error('unauthorized'); };
    const broken = async () => { throw new Error('HTTP 500'); };
    const silent = async () => { throw {}; };
    for (const [fn, pattern] of [[unauthorized, /expired/], [broken, /\(HTTP 500\)/], [silent, /^Could not (load|send|delete) .*[^)]\.$/]]) {
      const { tools } = setup({ api: { listRequests: fn, searchRequests: fn, result: fn, ask: fn, answer: fn, deleteRequest: fn } });
      for (const t of tools) {
        expect((await t.execute({ id: 'r1', query: 'q', text: 'hi', conversation_id: 'r1' })).error).toMatch(pattern);
      }
    }
  });

  it('post_message starts a new conversation with the chosen engine', async () => {
    const { tool, fakeApi, onChange } = setup();
    expect(await tool('post_message').execute({ text: ' こんにちは ' })).toEqual({ id: 'new1', engine: 'instinct', status: 'pending' });
    expect(fakeApi.ask).toHaveBeenCalledWith('tok', 'こんにちは', 'instinct');
    await tool('post_message').execute({ text: 'hi', engine: 'Muse' });
    expect(fakeApi.ask).toHaveBeenLastCalledWith('tok', 'hi', 'muse-slack');
    await tool('post_message').execute({ text: 'hi', engine: 'groq' });
    expect(fakeApi.ask).toHaveBeenLastCalledWith('tok', 'hi', 'groq');
    await tool('post_message').execute({ text: 'hi', engine: 'unknown' });
    expect(fakeApi.ask).toHaveBeenLastCalledWith('tok', 'hi', 'instinct');
    expect(onChange).toHaveBeenCalledWith({ type: 'post', id: 'new1' });
  });

  it('post_message validates text', async () => {
    const { tool, fakeApi } = setup();
    expect((await tool('post_message').execute({})).error).toMatch(/text is required/);
    expect((await tool('post_message').execute({ text: '   ' })).error).toMatch(/text is required/);
    expect((await tool('post_message').execute({ text: 'x'.repeat(18001) })).error).toMatch(/too long/);
    expect(fakeApi.ask).not.toHaveBeenCalled();
  });

  it('post_message posts a follow-up, honoring duet and group conversations', async () => {
    const { tool, fakeApi, fakeGroupApi } = setup();
    expect(await tool('post_message').execute({ text: '続き', conversation_id: 'r1' })).toEqual({ id: 'r1', engine: 'groq', status: 'pending' });
    expect(fakeApi.answer).toHaveBeenCalledWith('tok', 'r1', '続き', {});

    const duet = setup({ api: { listRequests: async () => ({ requests: [{ id: 'd1', engine: 'duet', status: 'pending' }] }) } });
    await duet.tool('post_message').execute({ text: '続き', conversation_id: 'd1' });
    expect(duet.fakeApi.answer).toHaveBeenCalledWith('tok', 'd1', '続き', { engine: 'duet' });

    const group = setup({ api: { listRequests: async () => ({ requests: [{ id: 'g9', engine: 'group', status: 'pending' }] }) } });
    expect(await group.tool('post_message').execute({ text: '@Muse 元気ですか', conversation_id: 'g9' })).toEqual({ id: 'g9', engine: 'group', status: 'pending' });
    expect(group.fakeGroupApi.sendGroup).toHaveBeenCalledWith('tok', 'g9', expect.objectContaining({ text: '@Muse 元気ですか' }));
    expect(group.fakeApi.answer).not.toHaveBeenCalled();
    expect(fakeGroupApi.sendGroup).not.toHaveBeenCalled();
  });

  it('post_message creates a group conversation when engine is group', async () => {
    const { tool, fakeApi, fakeGroupApi } = setup();
    expect(await tool('post_message').execute({ text: '@all 相談です\n本文', engine: 'group' })).toEqual({ id: 'g1', engine: 'group', status: 'pending' });
    expect(fakeGroupApi.createGroup).toHaveBeenCalledWith('tok', '@all 相談です', expect.stringMatching(/^[a-f0-9]{32}$/));
    expect(fakeGroupApi.sendGroup).toHaveBeenCalledWith('tok', 'g1', expect.objectContaining({ text: '@all 相談です\n本文' }));
    expect(fakeApi.ask).not.toHaveBeenCalled();
  });

  it('delete_conversation deletes exactly one conversation', async () => {
    const { tool, fakeApi, onChange } = setup();
    expect(await tool('delete_conversation').execute({ conversation_id: ' r1 ' })).toEqual({ ok: true, id: 'r1', deleted: true });
    expect(fakeApi.deleteRequest).toHaveBeenCalledWith('tok', 'r1');
    expect(onChange).toHaveBeenCalledWith({ type: 'delete', id: 'r1' });
    expect((await tool('delete_conversation').execute({})).error).toMatch(/conversation_id is required/);
    const failing = setup({ api: { deleteRequest: async () => { throw new Error('request not found'); } } });
    expect((await failing.tool('delete_conversation').execute({ conversation_id: 'x' })).error).toMatch(/Could not delete the conversation \(request not found\)/);
  });
});
