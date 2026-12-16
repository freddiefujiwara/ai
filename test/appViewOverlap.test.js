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

// Regression tests for the view-overlap bug: the thread screen and
// the new-conversation screen share one template and one set of
// state (messages / currentStatus / threadLoading). While a thread
// was still loading, navigating away let the late response write the
// previous conversation's messages, status notes and loading state
// into the screen the user had moved to, so two views' contents
// appeared mixed on one screen.

const THREAD_A = {
  id: 'c1', status: 'timeout', round: 1,
  created_at: '2026-12-03T08:52:00.000Z', last_activity_at: '2026-12-03T08:52:00.000Z',
  title: '', preview: '前の会話A',
};
const THREAD_B = {
  id: 'c2', status: 'replied', round: 1,
  created_at: '2026-12-03T09:00:00.000Z', last_activity_at: '2026-12-03T09:00:00.000Z',
  title: '', preview: '次の会話B',
};
const A_MESSAGES = [
  { round: 1, direction: 'out', text: 'Aへの依頼です', at: '2026-12-03T08:52:00.000Z' },
];
const B_MESSAGES = [
  { round: 1, direction: 'out', text: 'Bへの依頼です', at: '2026-12-03T09:00:00.000Z' },
  { round: 1, direction: 'in', text: 'Bからの返信です', at: '2026-12-03T09:01:00.000Z' },
];

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

function tabButton(label) {
  return [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.trim() === label);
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
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD_A }, { ...THREAD_B }] }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mountToList() {
  app = createApp(App);
  app.mount(el);
  await flush();
  tabButton('依頼').click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
}

describe('view transitions while a thread is loading', () => {
  it('keeps the previous thread out of the new-conversation screen when its load finishes late', async () => {
    let releaseLoad;
    result.mockImplementation(() => new Promise((resolve) => {
      releaseLoad = () => resolve({
        ok: true, id: 'c1', status: 'timeout', round: 1, title: '', messages: [...A_MESSAGES],
      });
    }));
    await mountToList();

    // Open conversation A; its load stays in flight.
    [...el.querySelectorAll('.request-row')].find((r) => r.textContent.includes('前の会話A')).click();
    await flush();
    expect(el.querySelector('.thread-loading')).not.toBeNull();
    expect(el.querySelector('.thread-loading').getAttribute('role')).toBe('status');
    expect(el.querySelectorAll('.thread-loading .skeleton-card').length).toBeGreaterThan(0);
    expect(el.querySelector('.thread-actions')).toBeNull();

    // Move to a new conversation before the load returns. The new
    // screen must be clean right away: no leftover loading spinner,
    // and the composer must be usable.
    await openNewRequest();
    await flush();
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい依頼');
    expect(el.querySelector('.thread-loading')).toBeNull();
    expect(el.querySelector('.thread-actions')).toBeNull();
    expect(el.querySelector('.engine-toggle')).not.toBeNull();
    expect(el.querySelector('.composer textarea').disabled).toBe(false);
    expect(el.querySelectorAll('.bubble')).toHaveLength(0);

    // The late response for A must not leak into the new screen:
    // neither its messages nor its timeout note may appear.
    releaseLoad();
    await flush();
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい依頼');
    expect(el.querySelectorAll('.bubble')).toHaveLength(0);
    expect(el.textContent).not.toContain('Aへの依頼です');
    expect(el.textContent).not.toContain('10分経っても返信がありませんでした');
    expect(el.querySelector('.engine-toggle')).not.toBeNull();
  });

  it('does not let a superseded thread load overwrite the conversation opened next', async () => {
    let releaseA;
    result.mockImplementation((token, id) => {
      if (id === 'c1') {
        return new Promise((resolve) => {
          releaseA = () => resolve({
            ok: true, id: 'c1', status: 'timeout', round: 1, title: '', messages: [...A_MESSAGES],
          });
        });
      }
      return Promise.resolve({
        ok: true, id: 'c2', status: 'replied', round: 1, title: '', messages: [...B_MESSAGES],
      });
    });
    await mountToList();

    // Start loading A, go back to the list, then open B instead.
    [...el.querySelectorAll('.request-row')].find((r) => r.textContent.includes('前の会話A')).click();
    await flush();
    expect(el.querySelector('.thread-loading')).not.toBeNull();
    tabButton('依頼').click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    [...el.querySelectorAll('.request-row')].find((r) => r.textContent.includes('次の会話B')).click();
    await flush();
    expect(el.textContent).toContain('Bからの返信です');
    expect(el.querySelector('.thread-loading')).toBeNull();

    // A's load finishing late must leave B's screen and URL alone.
    releaseA();
    await flush();
    expect(el.textContent).toContain('Bへの依頼です');
    expect(el.textContent).toContain('Bからの返信です');
    expect(el.textContent).not.toContain('Aへの依頼です');
    expect(el.textContent).not.toContain('10分経っても返信がありませんでした');
    expect(window.location.pathname).toContain('c2');
    expect(window.location.pathname).not.toContain('c1');
  });

  it('keeps a late thread response out of the translate screen and the new screen after it', async () => {
    let releaseLoad;
    result.mockImplementation(() => new Promise((resolve) => {
      releaseLoad = () => resolve({
        ok: true, id: 'c1', status: 'timeout', round: 1, title: '', messages: [...A_MESSAGES],
      });
    }));
    await mountToList();

    [...el.querySelectorAll('.request-row')].find((r) => r.textContent.includes('前の会話A')).click();
    await flush();
    expect(el.querySelector('.thread-loading')).not.toBeNull();

    // Move to the translate tab while A is still loading, then let
    // the load finish there.
    tabButton('翻訳').click();
    await flush();
    expect(el.querySelector('.translate-head')).not.toBeNull();
    expect(el.querySelector('.thread-loading')).toBeNull();
    releaseLoad();
    await flush();

    // Going to a new conversation afterwards shows a clean screen.
    await openNewRequest();
    await flush();
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい依頼');
    expect(el.querySelector('.thread-loading')).toBeNull();
    expect(el.querySelectorAll('.bubble')).toHaveLength(0);
    expect(el.textContent).not.toContain('Aへの依頼です');
    expect(el.textContent).not.toContain('10分経っても返信がありませんでした');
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
