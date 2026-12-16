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


async function openThread(resultImpl, idx = 0) {
  result.mockImplementation(resultImpl);
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelectorAll('.request-row')[idx].click();
  await flush();
}

async function openRow(idx) {
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelectorAll('.request-row')[idx].click();
  await flush();
}

function setDraft(text) {
  const ta = el.querySelector('.composer textarea');
  ta.value = text;
  ta.dispatchEvent(new Event('input'));
}

describe('a sent message survives switching threads', () => {
  it('shows the sent text from the cache when coming back before the server reflects it', async () => {
    const T2 = { ...THREAD, id: 'c2', preview: '別の会話' };
    listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD }, T2] }));
    const impl = async (_t, id) => ({
      ok: true, id, status: 'replied', round: 1, title: '',
      messages: id === 'c1' ? FIRST.map((m) => ({ ...m })) : [{ round: 1, direction: 'out', text: '別の質問', at: '2026-11-25T02:00:00.000Z' }],
    });
    await openThread(impl, 0);
    let resolveAnswer;
    answer.mockImplementation(() => new Promise((r) => { resolveAnswer = r; }));
    setDraft('戻っても消えない文');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    // leave for another thread while the send is still in flight
    await openRow(1);
    resolveAnswer({ ok: true, id: 'c1', status: 'pending', round: 2 });
    await flush();
    // the other thread must not receive the sent text
    expect(el.textContent).not.toContain('戻っても消えない文');
    // come back; the server still returns the old content
    await openRow(0);
    const bubbles = [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');
    expect(bubbles).toContain('戻っても消えない文');
  });
});
