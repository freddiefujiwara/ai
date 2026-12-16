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
  it('shows the sent text at once, keeps it while auto-resending, and drops it when all retries fail', async () => {
    await openThread(async () => ({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: FIRST.map((m) => ({ ...m })) }));
    answer.mockRejectedValue(new Error('boom'));
    setDraft('送信中に見える文');
    await flush();
    el.querySelector('.composer .primary-btn').click();
    await flush();
    // 送信の応答を待たず、文はすぐ会話に出る (入力欄はその場で空)。
    const during = [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');
    expect(during).toContain('送信中に見える文');
    expect(el.querySelector('.composer textarea').value).toBe('');
    // 自動再送 (2s, 4s, 8s, 16s のバックオフ) のあいだも文は残る。
    for (const ms of [2000, 4000, 8000]) {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
      const retrying = [...el.querySelectorAll('.bubble')].map((b) => b.textContent).join('\n');
      expect(retrying).toContain('送信中に見える文');
    }
    // 5回目の失敗で諦める: 文は下書きへ戻り、仮表示は消える。
    await vi.advanceTimersByTimeAsync(16000);
    await flush();
    expect(answer).toHaveBeenCalledTimes(5);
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
