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
  rename: vi.fn(),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(),
}));

const groqFake = vi.hoisted(() => ({ chat: vi.fn(), register: vi.fn(), clients: [] }));
vi.mock('../src/lib/groq-direct.js', () => ({
  createGroqDirectClient: vi.fn((opts) => {
    groqFake.clients.push(opts);
    return { chat: groqFake.chat, register: groqFake.register };
  }),
}));

import App from '../src/App.vue';
import { listRequests, ask, answer, result } from '../src/lib/api.js';

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  // The fixture conversation is already seen: these tests are about
  // the open/send flow, not the unread-reply prefetch (which would
  // otherwise add its own result() call for an unread reply).
  localStorage.setItem('ai:seen:v1', JSON.stringify({ c1: { repliedRound: 1 }, g1: { repliedRound: 1 } }));
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [] }));
  groqFake.clients.length = 0;
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mountApp() {
  app = createApp(App);
  app.mount(el);
  await flush();
}

function setDraft(text) {
  const ta = el.querySelector('.composer textarea');
  ta.value = text;
  ta.dispatchEvent(new Event('input'));
}

async function openNewGroqThread() {
  await openNewRequest();
  await flush();
  [...el.querySelectorAll('.engine-option')].find((b) => b.textContent.includes('Groq')).click();
  await flush();
}

function bubbleTexts() {
  return [...el.querySelectorAll('.bubble')].map((b) => b.textContent);
}

describe('chat via direct Groq calls', () => {
  it('new conversation: answers at once, registers without an id, then moves to the conversation URL', async () => {
    groqFake.chat.mockImplementation(async () => '直接の回答です');
    groqFake.register.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'replied' }));
    result.mockImplementation(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'groq',
      messages: [
        { round: 1, direction: 'out', text: '質問です', at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: '直接の回答です', at: '2026-11-25T01:00:05.000Z' },
      ],
    }));
    await mountApp();
    await openNewGroqThread();
    setDraft('質問です');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();

    // The answer is on screen without the ask flow.
    const texts = bubbleTexts().join('\n');
    expect(texts).toContain('質問です');
    expect(texts).toContain('直接の回答です');
    expect(ask).not.toHaveBeenCalled();
    // The client is created for this app with the session token.
    expect(groqFake.clients[0].app).toBe('ai');
    expect(groqFake.clients[0].sessionToken).toBe('dummy');
    expect(groqFake.chat).toHaveBeenCalledTimes(1);
    expect(groqFake.chat.mock.calls[0][0]).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: [{ role: 'user', content: '質問です' }],
    });
    // Registered as a new conversation (no id in the entry).
    expect(groqFake.register).toHaveBeenCalledTimes(1);
    expect(groqFake.register.mock.calls[0][0]).toEqual({
      model: 'openai/gpt-oss-120b', prompt: '質問です', answer: '直接の回答です',
    });
    // The returned id moves the URL to the conversation, like ask did.
    expect(window.location.pathname).toBe('/ai/c1/groq/120b');
  });

  it('does not show a locally generated answer as delivered if auth rejects its registration', async () => {
    groqFake.chat.mockResolvedValue('未同期の回答');
    let rejectRegister;
    groqFake.register.mockReturnValue(new Promise((_resolve, reject) => { rejectRegister = reject; }));
    await mountApp();
    await openNewGroqThread();
    setDraft('同期を確認する質問');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    expect(groqFake.register).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.bubble.out.send-pending [role="status"]').textContent).toBe('送信中');
    expect(bubbleTexts()).not.toContain('未同期の回答');
    rejectRegister(new Error('unauthorized'));
    await flush();
    expect(el.textContent).toContain('もう一度ログインしてください');
    expect(window.location.pathname).not.toMatch(/local-/);
    expect(ask).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it('continuation: past exchanges are sent as context and register appends to the same conversation', async () => {
    const thread = {
      id: 'g1', status: 'replied', round: 1, engine: 'groq',
      created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
      title: '', preview: '最初の質問',
    };
    listRequests.mockImplementation(async () => ({ ok: true, requests: [thread] }));
    let resultCalls = 0;
    result.mockImplementation(async () => {
      resultCalls += 1;
      const messages = [
        { round: 1, direction: 'out', text: '最初の質問', at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: '最初の回答', at: '2026-11-25T01:00:05.000Z' },
      ];
      if (resultCalls > 1) {
        messages.push(
          { round: 2, direction: 'out', text: '続きの質問', at: '2026-11-25T01:02:00.000Z' },
          { round: 2, direction: 'in', text: '続きの回答', at: '2026-11-25T01:02:05.000Z' },
        );
      }
      return { ok: true, id: 'g1', status: 'replied', round: resultCalls > 1 ? 2 : 1, title: '', engine: 'groq', messages };
    });
    groqFake.chat.mockImplementation(async () => '続きの回答');
    groqFake.register.mockImplementation(async () => ({ ok: true, id: 'g1', status: 'replied' }));
    await mountApp();
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    el.querySelector('.request-row').click();
    await flush();

    setDraft('続きの質問');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();

    expect(answer).not.toHaveBeenCalled();
    expect(groqFake.chat).toHaveBeenCalledTimes(1);
    // Context: the whole past exchange precedes the new question.
    expect(groqFake.chat.mock.calls[0][0].messages).toEqual([
      { role: 'user', content: '最初の質問' },
      { role: 'assistant', content: '最初の回答' },
      { role: 'user', content: '続きの質問' },
    ]);
    // Only this round is registered, against the existing conversation.
    expect(groqFake.register).toHaveBeenCalledTimes(1);
    expect(groqFake.register.mock.calls[0][0]).toEqual({
      id: 'g1', model: 'openai/gpt-oss-120b', prompt: '続きの質問', answer: '続きの回答',
    });
    const texts = bubbleTexts().join('\n');
    expect(texts).toContain('続きの質問');
    expect(texts).toContain('続きの回答');
  });

  it('falls back to ask when the direct call fails, showing the ask answer without a result fetch', async () => {
    groqFake.chat.mockImplementation(async () => { throw new Error('network down'); });
    ask.mockImplementation(async () => ({
      ok: true, id: 'n9', status: 'replied', engine: 'groq', answer: 'ask 経由の回答',
    }));
    await mountApp();
    await openNewGroqThread();
    setDraft('質問です');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();

    expect(ask).toHaveBeenCalledTimes(1);
    expect(groqFake.register).not.toHaveBeenCalled();
    expect(result).not.toHaveBeenCalled();
    const texts = bubbleTexts().join('\n');
    expect(texts).toContain('質問です');
    expect(texts).toContain('ask 経由の回答');
    expect(window.location.pathname).toBe('/ai/n9/groq/120b');
  });

  it('falls back to ask plus result polling when the direct path is unavailable', async () => {
    groqFake.chat.mockImplementation(async () => { throw new Error('groq_key_unavailable'); });
    ask.mockImplementation(async () => ({ ok: true, id: 'n8', status: 'pending', engine: 'groq' }));
    result.mockImplementation(async () => ({
      ok: true, id: 'n8', status: 'replied', round: 1, title: '', engine: 'groq',
      messages: [
        { round: 1, direction: 'out', text: '質問です', at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: 'ポーリングで届いた回答', at: '2026-11-25T01:00:05.000Z' },
      ],
    }));
    await mountApp();
    await openNewGroqThread();
    setDraft('質問です');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();

    expect(ask).toHaveBeenCalledTimes(1);
    expect(result).toHaveBeenCalled();
    expect(bubbleTexts().join('\n')).toContain('ポーリングで届いた回答');
  });
});

// 新しい依頼は、依頼タブ (一覧) の「新しい依頼」ボタンから始める。
async function openNewRequest() {
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.trim() === '依頼').click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelector('.new-request').click();
}
