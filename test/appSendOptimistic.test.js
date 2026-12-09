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
  deleteRequest: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, answer, result } from '../src/lib/api.js';

// Dummy data only.
const THREAD = {
  id: 'c1', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview: '最初の質問',
};
const FIRST = [
  { round: 1, direction: 'out', text: '最初の質問', at: '2026-11-25T01:00:00.000Z' },
  { round: 1, direction: 'in', text: '最初の回答', at: '2026-11-25T01:00:05.000Z' },
];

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
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD }] }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function openThread(resultImpl) {
  result.mockImplementation(resultImpl);
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelector('.request-row').click();
  await flush();
}

function setDraft(text) {
  const ta = el.querySelector('.composer textarea');
  ta.value = text;
  ta.dispatchEvent(new Event('input'));
}


describe('send shows the message at once and keeps the list current', () => {
  it('shows the sent text while ask is still pending, and drops it when ask fails', async () => {
    await openThread(async () => ({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: FIRST.map((m) => ({ ...m })) }));
    let rejectAnswer;
    answer.mockImplementation(() => new Promise((_, rej) => { rejectAnswer = rej; }));
    setDraft('送信中に見える文');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    expect(el.querySelector('.composer .primary-btn').textContent).toContain('送信中');
    const during = [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');
    expect(during).toContain('送信中に見える文');
    rejectAnswer(new Error('boom'));
    await flush();
    const after = [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');
    expect(after).not.toContain('送信中に見える文');
    expect(el.textContent).toContain('送信できませんでした');
  });

  it('does not duplicate the optimistic text after answer returns', async () => {
    await openThread(async () => ({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: FIRST.map((m) => ({ ...m })) }));
    answer.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'pending', round: 2 }));
    result.mockImplementation(() => new Promise(() => {}));
    setDraft('一度だけ');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    const bubbles = [...el.querySelectorAll('.bubble')].map((b) => b.textContent);
    expect(bubbles.filter((t) => t.includes('一度だけ'))).toHaveLength(1);
  });

  it('updates the conversation list right after sending (no wait for polling)', async () => {
    await openThread(async () => ({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: FIRST.map((m) => ({ ...m })) }));
    answer.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'pending', round: 2 }));
    result.mockImplementation(() => new Promise(() => {}));
    const before = listRequests.mock.calls.length;
    setDraft('続き');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    // a background list refresh is started by the send itself
    expect(listRequests.mock.calls.length).toBeGreaterThan(before);
  });
});
