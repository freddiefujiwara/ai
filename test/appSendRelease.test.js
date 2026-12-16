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

describe('send does not wait for the final refresh', () => {
  it('releases the send button when answer returns and shows the sent text', async () => {
    let calls = 0;
    await openThread(async () => {
      calls += 1;
      // the first fetch (opening) answers; the refresh after send never returns
      if (calls === 1) return { ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: FIRST.map((m) => ({ ...m })) };
      return new Promise(() => {});
    });
    answer.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'pending', round: 2 }));
    setDraft('続きの質問です');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();

    expect(answer).toHaveBeenCalledTimes(1);
    expect(calls).toBe(2); // the refresh was started, and is still pending
    const button = el.querySelector('.composer .primary-btn');
    expect(button.textContent).not.toContain('送信中');
    const bubbles = [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');
    expect(bubbles).toContain('続きの質問です');
  });

  it('does not duplicate the sent text once the refresh returns', async () => {
    let calls = 0;
    await openThread(async () => {
      calls += 1;
      const messages = FIRST.map((m) => ({ ...m }));
      if (calls > 1) messages.push({ round: 2, direction: 'out', text: '続きの質問です', at: '2026-11-25T01:02:00.000Z' });
      return { ok: true, id: 'c1', status: calls > 1 ? 'pending' : 'replied', round: calls > 1 ? 2 : 1, title: '', messages };
    });
    answer.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'pending', round: 2 }));
    setDraft('続きの質問です');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    const bubbles = [...el.querySelectorAll('.bubble')].map((b) => b.textContent);
    expect(bubbles.filter((t) => t.includes('続きの質問です'))).toHaveLength(1);
  });
});

describe('polling does not overlap result calls', () => {
  it('skips a poll tick while the previous result call is still pending', async () => {
    let calls = 0;
    await openThread(async () => {
      calls += 1;
      if (calls === 1) return { ok: true, id: 'c1', status: 'pending', round: 1, title: '', messages: [FIRST[0]] };
      return new Promise(() => {}); // slow server: never answers
    });
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000); // first poll starts and hangs
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(30_000); // six more ticks must be skipped
    expect(calls).toBe(2);
  });
});
