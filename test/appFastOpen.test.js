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
  rename: vi.fn(), markRead: vi.fn().mockResolvedValue({ ok: true }),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(),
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
  // The fixture conversation is already seen: these tests are about
  // the open/send flow, not the unread-reply prefetch (which would
  // otherwise add its own result() call for an unread reply).
  localStorage.setItem('ai:seen:v1', JSON.stringify({ c1: { repliedRound: 1 } }));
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


describe('opening an instinct conversation for the first time', () => {
  it('reads the stored content first (collect=false), then collects replies in the background', async () => {
    listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD, engine: 'instinct' }] }));
    const calls = [];
    await openThread(async (token, id, opts) => {
      calls.push(opts || null);
      return { ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'instinct', messages: FIRST.map((m) => ({ ...m })) };
    });
    expect(calls[0]).toEqual({ collect: false });
    expect(calls[1]).toBeNull();
    expect(el.textContent).not.toContain('読み込んでいます');
    expect([...el.querySelectorAll('.bubble')]).toHaveLength(2);
  });

  it('does not use the fast read for other engines', async () => {
    const calls = [];
    await openThread(async (token, id, opts) => {
      calls.push(opts || null);
      return { ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: FIRST.map((m) => ({ ...m })) };
    });
    expect(calls).toEqual([null]);
  });
});
