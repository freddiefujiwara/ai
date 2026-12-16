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

import App from '../src/App.vue';
import { listRequests, ask, answer, result } from '../src/lib/api.js';

let app;
let el;

async function flush() {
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
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [] }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

function setSelect(selector, value) {
  const sel = el.querySelector(selector);
  sel.value = value;
  sel.dispatchEvent(new Event('change'));
}

function setDraft(text) {
  const ta = el.querySelector('.composer textarea');
  ta.value = text;
  ta.dispatchEvent(new Event('input'));
}

describe('groq model select in chat', () => {
  it('shows only for groq on a new conversation and sends the chosen model with ask', async () => {
    ask.mockImplementation(async () => ({ ok: true, id: 'n1', status: 'replied', engine: 'groq' }));
    result.mockImplementation(async () => ({
      ok: true, id: 'n1', status: 'replied', round: 1, title: '', engine: 'groq',
      messages: [
        { round: 1, direction: 'out', text: '質問です', at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: '回答です', at: '2026-11-25T01:00:05.000Z' },
      ],
    }));
    app = createApp(App);
    app.mount(el);
    await flush();
    await openNewRequest();
    await flush();

    // Muse (the default engine) has no model select.
    expect(el.querySelector('#chat-model-select')).toBeNull();

    const groqOption = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Groq'));
    groqOption.click();
    await flush();

    const select = el.querySelector('#chat-model-select');
    expect(select).not.toBeNull();
    expect(select.value).toBe('openai/gpt-oss-120b');
    setSelect('#chat-model-select', 'openai/gpt-oss-20b');
    setDraft('質問です');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][1]).toBe('質問です');
    expect(ask.mock.calls[0][2]).toBe('groq');
    expect(ask.mock.calls[0][3]).toEqual({ model: 'openai/gpt-oss-20b' });
    // The choice is remembered on the device.
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('openai/gpt-oss-20b');
  });

  it('shows for an existing groq conversation and sends the model with answer', async () => {
    const thread = {
      id: 'g1', status: 'replied', round: 1, engine: 'groq',
      created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
      title: '', preview: 'groq の会話',
    };
    listRequests.mockImplementation(async () => ({ ok: true, requests: [thread] }));
    result.mockImplementation(async () => ({
      ok: true, id: 'g1', status: 'replied', round: 1, title: '', engine: 'groq',
      messages: [
        { round: 1, direction: 'out', text: '最初の質問', at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: '最初の回答', at: '2026-11-25T01:00:05.000Z' },
      ],
    }));
    answer.mockImplementation(async () => ({ ok: true, id: 'g1', status: 'replied', round: 2, engine: 'groq' }));
    app = createApp(App);
    app.mount(el);
    await flush();
    // The default screen is the translate panel; go to the list via the 一覧 tab.
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    el.querySelector('.request-row').click();
    await flush();

    const select = el.querySelector('#chat-model-select');
    expect(select).not.toBeNull();
    setSelect('#chat-model-select', 'qwen/qwen3.8-27b');
    setDraft('続きの質問');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();

    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0][2]).toBe('続きの質問');
    expect(answer.mock.calls[0][3]).toEqual({ model: 'qwen/qwen3.8-27b' });
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('qwen/qwen3.8-27b');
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
