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
import { listRequests } from '../src/lib/api.js';

let app;
let el;
const resolvers = [];

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

function tab(label) {
  return [...el.querySelectorAll('.site-nav .nav-tabs button')]
    .find((b) => b.textContent.trim() === label);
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
  resolvers.length = 0;
  // The first list fetch stays pending, like a slow network at load.
  listRequests.mockImplementation(() => new Promise((resolve) => {
    resolvers.push(() => resolve({ ok: true, requests: [] }));
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('a tab tapped while the first load is still running', () => {
  it('stays on 依頼 once the load finishes (no jump back to 翻訳)', async () => {
    window.history.pushState(null, '', '/ai/');
    app = createApp(App);
    app.mount(el);
    await flush();
    expect(tab('依頼')).toBeTruthy();
    tab('依頼').click();
    await flush();
    expect(window.location.pathname).toMatch(/^\/ai\/new\//);

    resolvers.forEach((r) => r());
    await flush();
    await flush();

    expect(window.location.pathname).toMatch(/^\/ai\/new\//);
    expect(tab('依頼').classList.contains('active')).toBe(true);
    expect(el.querySelector('.translate-input')).toBeNull();
  });
});
