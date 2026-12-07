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
import { shareLogin, issueShareLink, listRequests } from '../src/lib/api.js';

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

async function mountAt(url) {
  window.history.pushState(null, '', url);
  app = createApp(App);
  app.mount(el);
  await flush();
}

function storedSession() {
  const raw = localStorage.getItem('ai:session:v1');
  return raw ? JSON.parse(raw) : null;
}

describe('temporary access link (#share=<token>)', () => {
  it('exchanges the token, saves the session and removes the hash', async () => {
    shareLogin.mockResolvedValue({
      ok: true,
      sessionToken: 'dummy-session',
      expiresAt: '2999-01-01T00:00:00.000Z',
    });
    const before = window.history.length;
    await mountAt('/ai/#share=dummy-share-token');

    expect(shareLogin).toHaveBeenCalledWith('dummy-share-token');
    expect(storedSession()?.token).toBe('dummy-session');
    // Lands on the usual entrance (translate screen) with no hash
    // and no token left in the URL; replaceState adds no history.
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(window.location.pathname).toBe('/ai/translate/auto-en/groq/120b');
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain('dummy-share-token');
    expect(window.history.length).toBe(before + 1); // only mountAt's pushState
  });

  it('refreshes the session when opened while already signed in', async () => {
    localStorage.setItem(
      'ai:session:v1',
      JSON.stringify({ token: 'old-dummy-session', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
    );
    shareLogin.mockResolvedValue({
      ok: true,
      sessionToken: 'new-dummy-session',
      expiresAt: '2999-01-01T00:00:00.000Z',
    });
    await mountAt('/ai/#share=dummy-share-token');

    expect(shareLogin).toHaveBeenCalledWith('dummy-share-token');
    expect(storedSession()?.token).toBe('new-dummy-session');
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('shows the sign-in screen with a message when the link is invalid', async () => {
    shareLogin.mockRejectedValue(new Error('unauthorized'));
    await mountAt('/ai/#share=dummy-expired-token');

    expect(shareLogin).toHaveBeenCalledWith('dummy-expired-token');
    expect(storedSession()).toBeNull();
    expect(el.textContent).toContain('Googleログインが必要です');
    expect(el.textContent).toContain('一時アクセスリンクが無効か、期限切れです');
    expect(window.location.pathname).toBe('/ai/');
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain('dummy-expired-token');
  });
});

describe('issuing a temporary access link', () => {
  beforeEach(() => {
    localStorage.setItem(
      'ai:session:v1',
      JSON.stringify({ token: 'dummy-session', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
    );
  });

  it('shows the issued link with its expiry and copies it', async () => {
    issueShareLink.mockResolvedValue({
      ok: true,
      shareToken: 'dummy-issued-token',
      expiresAt: '2999-01-01T00:00:00.000Z',
    });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    await mountAt('/ai/');

    const issueButton = [...el.querySelectorAll('button')]
      .find((b) => b.textContent.trim() === '一時アクセスリンクを発行');
    expect(issueButton).not.toBeUndefined();
    issueButton.click();
    await flush();

    expect(issueShareLink).toHaveBeenCalledWith('dummy-session');
    const input = el.querySelector('.share-link-input');
    expect(input).not.toBeNull();
    expect(input.value).toBe(`${window.location.origin}/ai/#share=dummy-issued-token`);
    expect(el.querySelector('.share-link-note').textContent).toContain('有効期限');
    expect(el.querySelector('.share-link-note').textContent).toContain('再発行すると、以前のリンクは無効になります');

    const copyButton = [...el.querySelectorAll('button')]
      .find((b) => b.textContent.trim() === 'コピー');
    copyButton.click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/ai/#share=dummy-issued-token`);
    expect(el.textContent).toContain('コピーしました');
  });

  it('shows an error when issuing fails', async () => {
    issueShareLink.mockRejectedValue(new Error('api_error'));
    await mountAt('/ai/');

    const issueButton = [...el.querySelectorAll('button')]
      .find((b) => b.textContent.trim() === '一時アクセスリンクを発行');
    issueButton.click();
    await flush();

    expect(el.querySelector('.share-link-input')).toBeNull();
    expect(el.textContent).toContain('一時アクセスリンクを発行できませんでした');
  });
});
