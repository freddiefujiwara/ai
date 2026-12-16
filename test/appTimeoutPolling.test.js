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
import { listRequests, result } from '../src/lib/api.js';

const THREAD = {
  id: 'c1', status: 'timeout', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview: 'タイムアウト確認用の会話',
};

const OUT_MSG = { round: 1, direction: 'out', text: '時間のかかる依頼です', at: '2026-11-25T01:00:00.000Z' };
const IN_MSG = { round: 1, direction: 'in', text: '遅れて届いた返信です', at: '2026-11-25T03:00:00.000Z' };

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  // A previous test may have pushed a thread URL; reset it so the
  // app does not deep-link straight into that conversation on mount.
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

async function mountAndOpen(resultImpl) {
  result.mockImplementation(resultImpl);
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
}

describe('timeout thread polling', () => {
  it('keeps polling every 60 seconds while the status is timeout (not every 5 seconds)', async () => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'timeout', round: 1, title: '',
      messages: [{ ...OUT_MSG }],
    }));
    expect(result).toHaveBeenCalledTimes(1);
    // The note says the reply will show up here once it arrives,
    // instead of claiming there was no reply.
    expect(el.textContent).toContain('返信がまだ届いていません。届き次第、ここに表示されます。');
    expect(el.textContent).not.toContain('10分経っても返信がありませんでした');

    // The fast pending cadence must not fire for a timeout thread.
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(result).toHaveBeenCalledTimes(1);

    // One slow interval later it fetches again, and keeps doing so.
    await vi.advanceTimersByTimeAsync(55_000);
    await flush();
    expect(result).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(result).toHaveBeenCalledTimes(3);
  });

  it('shows the reply and stops polling once the status flips to replied', async () => {
    let calls = 0;
    await mountAndOpen(async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: true, id: 'c1', status: 'timeout', round: 1, title: '',
          messages: [{ ...OUT_MSG }],
        };
      }
      return {
        ok: true, id: 'c1', status: 'replied', round: 1, title: '',
        messages: [{ ...OUT_MSG }, { ...IN_MSG }],
      };
    });
    expect(el.textContent).toContain('返信がまだ届いていません');
    expect(el.textContent).not.toContain('遅れて届いた返信です');

    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(result).toHaveBeenCalledTimes(2);
    expect(el.textContent).toContain('遅れて届いた返信です');
    expect(el.textContent).not.toContain('返信がまだ届いていません');

    // A replied thread is not polled any more.
    await vi.advanceTimersByTimeAsync(180_000);
    await flush();
    expect(result).toHaveBeenCalledTimes(2);
  });

  it('stops the timeout polling when leaving the thread', async () => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'timeout', round: 1, title: '',
      messages: [{ ...OUT_MSG }],
    }));
    expect(result).toHaveBeenCalledTimes(1);

    // Leave the thread: ☰ → 新しい依頼.
    el.querySelector('.nav-menu').click();
    await flush();
    el.querySelector('.new-request').click();
    await flush();

    await vi.advanceTimersByTimeAsync(180_000);
    await flush();
    expect(result).toHaveBeenCalledTimes(1);
  });
});

describe('pending thread polling (unchanged)', () => {
  it('still polls every 5 seconds while the status is pending', async () => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'pending', round: 1, title: '',
      messages: [{ ...OUT_MSG }],
    }));
    expect(result).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4999);
    await flush();
    expect(result).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(result).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(result).toHaveBeenCalledTimes(3);
  });
});
