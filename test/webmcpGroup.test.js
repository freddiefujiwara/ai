import { describe, expect, it, vi } from 'vitest';
import { createWebMcpTools } from '../src/webmcpTools.js';

const groupId = 'snapshot-group-01';
const group = { id: groupId, title: 'グループテスト' };
const common = { status: 'replied', last_reply_id: 'r2', round: 1 };
const requests = [
  { ...common, id: groupId, title: group.title, engine: 'group' },
  { ...common, id: 'dm', title: '個別', engine: 'duet' },
];

function setup({ result, read, session = { token: 'fake' } } = {}) {
  const listRequests = vi.fn(async () => ({ requests }));
  const dm = vi.fn(result || (async (_, id) => {
    if (id === groupId) throw new Error('request not found');
    return { id, title: '個別', engine: 'duet', messages: [] };
  }));
  const snapshot = vi.fn(read || (async (_, id, cursor) => cursor
    ? { group, messages: [{ author: 'duet', text: 'AIの返信' }] }
    : { group, messages: [{ author: 'user', text: '人の発言', attachments: [{ name: '写真.png', url: 'https://example.invalid/private' }] }], nextCursor: 'next' }));
  const [list, , get] = createWebMcpTools({
    getSession: () => session,
    getSeen: () => ({ dm: { lastReply: 'r2', repliedRound: 1 } }),
    api: { listRequests, result: dm },
    readGroup: snapshot,
  });
  return { list, get, listRequests, dm, snapshot };
}

describe('WebMCP individual and group reads', () => {
  it('lists both using the same IDs, filters titles, and retains unread behavior', async () => {
    const { list } = setup();
    expect((await list.execute()).conversations.map(({ id, engine }) => [id, engine])).toEqual([[groupId, 'グループ'], ['dm', 'Duet']]);
    expect((await list.execute({ unread_only: true })).conversations.map((c) => c.id)).toEqual([groupId]);
    expect((await list.execute({ query: 'グループ' })).conversations.map((c) => c.id)).toEqual([groupId]);
  });

  it('keeps the old individual call and opens a listed group ID with the same tool', async () => {
    const { get, dm, snapshot } = setup();
    expect((await get.execute({ id: 'dm' })).title).toBe('個別');
    expect(dm).toHaveBeenLastCalledWith('fake', 'dm', { collect: false });
    expect(snapshot).not.toHaveBeenCalled();
    const out = await get.execute({ id: groupId });
    expect(out).toMatchObject({ id: groupId, title: group.title, engine: 'グループ', message_count: 2 });
    expect(snapshot.mock.calls).toEqual([['fake', groupId, ''], ['fake', groupId, 'next']]);
    expect(out.messages).toEqual([
      { role: 'user', author: '藤原さん', at: null, text: '人の発言', attachments: ['写真.png'] },
      { role: 'assistant', author: 'Duet', at: null, text: 'AIの返信' },
    ]);
    expect((await get.execute({ id: groupId, max_messages: 1 })).messages.map((m) => m.author)).toEqual(['Duet']);
  });

  it('bounds paging, resumes with a cursor, and refuses a mismatched room', async () => {
    const { get, snapshot } = setup({ read: async (_, id, cursor) => {
      const n = Number(cursor || 0);
      return { group: { ...group, id }, messages: [{ author: 'muse', text: String(n) }], nextCursor: String(n + 1) };
    } });
    const first = await get.execute({ id: groupId, max_messages: 2 });
    expect(snapshot).toHaveBeenCalledTimes(4);
    expect(first.next_cursor).toBe('4');
    expect(first.messages.map((m) => m.text)).toEqual(['2', '3']);
    const next = await get.execute({ id: groupId, cursor: first.next_cursor });
    expect(next.messages[0].text).toBe('4');
    const wrong = setup({ read: async () => ({ group: { id: 'other room' }, messages: [] }) });
    expect((await wrong.get.execute({ id: groupId })).error).toMatch(/invalid group snapshot/);
  });

  it('does not try group access when signed out, unauthorized or transiently failing', async () => {
    const signedOut = setup({ session: null });
    expect((await signedOut.get.execute({ id: groupId })).error).toMatch(/Not signed in/);
    expect(signedOut.dm).not.toHaveBeenCalled();
    expect(signedOut.snapshot).not.toHaveBeenCalled();
    for (const message of ['unauthorized', 'HTTP 500']) {
      const { get, snapshot } = setup({ result: async () => { throw new Error(message); } });
      expect((await get.execute({ id: groupId })).error).toBeTruthy();
      expect(snapshot).not.toHaveBeenCalled();
    }
  });

  it('returns not found on the old backend rather than falling back to a mutating group read', async () => {
    const { get } = setup({ read: async () => { throw new Error('unknown action'); } });
    expect((await get.execute({ id: groupId })).error).toMatch(/request not found/);
  });
});
