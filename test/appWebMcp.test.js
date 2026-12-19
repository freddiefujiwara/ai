import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(),
  shareLogin: vi.fn(),
  issueShareLink: vi.fn(),
  ask: vi.fn(),
  answer: vi.fn(),
  result: vi.fn(),
  listRequests: vi.fn(),
  searchRequests: vi.fn(),
  rename: vi.fn(),
  markRead: vi.fn(),
  deleteRequest: vi.fn(),
  deleteAllRequests: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, result, markRead, rename } from '../src/lib/api.js';

let app;
let el;
let modelContext;

async function flush() {
  for (let i = 0; i < 4; i += 1) await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  modelContext = { tools: [], options: [], registerTool(tool, options) { this.tools.push(tool); this.options.push(options); } };
  document.modelContext = modelContext;
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ id: 'r1', status: 'replied', round: 1, preview: 'こんにちは' }] }));
  result.mockImplementation(async () => ({ ok: true, id: 'r1', status: 'replied', messages: [{ round: 1, direction: 'out', text: 'こんにちは', at: '2026-12-18T00:00:00.000Z' }] }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  delete document.modelContext;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('App registers WebMCP tools', () => {
  it('registers on mount, uses the current session, and unregisters on unmount', async () => {
    app = createApp(App);
    app.mount(el);
    await flush();
    expect(modelContext.tools.map((t) => t.name)).toEqual(['list_conversations', 'search_conversations', 'get_conversation', 'list_translations', 'post_message', 'delete_conversation', 'rename_conversation']);
    const list = modelContext.tools[0];
    expect((await list.execute({})).error).toMatch(/Not signed in/);

    app.unmount();
    app = null;
    expect(modelContext.options.every((o) => o.signal.aborted)).toBe(true);
  });

  it('reads with the stored session without changing the screen or marking read', async () => {
    localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'stored', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
    app = createApp(App);
    app.mount(el);
    await flush();
    const path = window.location.pathname;
    const [list, , get] = modelContext.tools;
    const listed = await list.execute({});
    expect(listed.conversations.map((c) => c.id)).toEqual(['r1']);
    expect(listed.conversations[0].unread).toBe(true);
    expect(listRequests).toHaveBeenLastCalledWith('stored');
    const convo = await get.execute({ id: 'r1' });
    expect(convo.messages).toEqual([{ role: 'user', round: 1, at: '2026-12-18T00:00:00.000Z', text: 'こんにちは' }]);
    expect(result).toHaveBeenLastCalledWith('stored', 'r1', { collect: false });
    expect(markRead).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe(path);
  });
  it('renames through WebMCP and shows the new name in the list', async () => {
    localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'stored', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
    rename.mockImplementation(async (token, id, title) => {
      listRequests.mockImplementation(async () => ({ ok: true, requests: [{ id: 'r1', status: 'replied', round: 1, preview: 'こんにちは', title }] }));
      return { ok: true, id, title };
    });
    app = createApp(App);
    app.mount(el);
    await flush();
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu').click();
    await flush();
    const row = () => el.querySelector('.request-row');
    expect(row().textContent).toContain('こんにちは');
    expect(row().textContent).not.toContain('新しい名前');
    const tool = modelContext.tools.find((t) => t.name === 'rename_conversation');
    expect(await tool.execute({ conversation_id: 'r1', title: '新しい名前' })).toEqual({ ok: true, id: 'r1', title: '新しい名前' });
    expect(rename).toHaveBeenCalledWith('stored', 'r1', '新しい名前');
    await flush();
    expect(row().textContent).toContain('新しい名前');
  });
});
