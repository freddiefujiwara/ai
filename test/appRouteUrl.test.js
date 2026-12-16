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
  id: 'c1', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:05:00.000Z',
  title: '', preview: 'URL確認用の会話',
};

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
  result.mockImplementation(async () => ({
    ok: true, id: 'c1', status: 'replied', round: 1, title: '',
    messages: [
      { round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' },
      { round: 1, direction: 'in', text: '返信です', at: '2026-11-25T01:05:00.000Z' },
    ],
  }));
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

function tab(label) {
  return [...el.querySelectorAll('.site-nav .nav-tabs button')]
    .find((b) => b.textContent.trim() === label);
}

function setSelect(selector, value) {
  const sel = el.querySelector(selector);
  sel.value = value;
  sel.dispatchEvent(new Event('change'));
}

describe('URL carries the view and the selections as a path', () => {
  it('reflects the default state into the path on load (replace, no new history entry)', async () => {
    const before = window.history.length;
    await mountAt('/ai/');
    // Bare /ai/ is the translate screen; the state is written back
    // as a path (defaults: groq + 120b, auto -> en).
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(window.location.pathname).toBe('/ai/translate/auto-en/groq/120b');
    expect(window.location.search).toBe('');
    expect(window.history.length).toBe(before + 1); // only mountAt's pushState
  });

  it('/ai/list no longer exists: it opens the default 翻訳 screen', async () => {
    await mountAt('/ai/list');
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(tab('翻訳').classList.contains('active')).toBe(true);
    expect(window.location.pathname).not.toContain('/list');
  });

  it('restores the translate selections from the path', async () => {
    await mountAt('/ai/translate/ja-zh/muse');
    const muse = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Muse'));
    expect(muse.classList.contains('active')).toBe(true);
    expect(el.querySelector('.translate-source-select').value).toBe('ja');
    expect(el.querySelector('.translate-target-select').value).toBe('zh');
    // The URL wins over the model pref: no model key means the pref
    // stands, and the engine is Muse so no model select is shown.
    expect(el.querySelector('#translate-model-select')).toBeNull();
  });

  it('restores the new-conversation engine and model from the path and syncs the pref', async () => {
    await mountAt('/ai/new/groq/20b');
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい依頼');
    const groq = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Groq'));
    expect(groq.classList.contains('active')).toBe(true);
    expect(el.querySelector('#chat-model-select').value).toBe('openai/gpt-oss-20b');
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('openai/gpt-oss-20b');
    expect(tab('依頼').classList.contains('active')).toBe(true);
  });

  it('selection changes replace the path (no history growth) and sync the model pref', async () => {
    await mountAt('/ai/new/groq/120b');
    const before = window.history.length;
    setSelect('#chat-model-select', 'qwen/qwen3.8-27b');
    await flush();
    expect(window.location.pathname).toBe('/ai/new/groq/qwen');
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('qwen/qwen3.8-27b');
    expect(window.history.length).toBe(before);

    // Switching the engine to Muse drops the model from the path.
    const claudeBtn = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Muse'));
    claudeBtn.click();
    await flush();
    expect(window.location.pathname).toBe('/ai/new/muse-slack');
    expect(window.history.length).toBe(before);
  });

  it('translate language changes replace the path', async () => {
    await mountAt('/ai/');
    const before = window.history.length;
    setSelect('.translate-target-select', 'ja');
    await flush();
    expect(window.location.pathname).toBe('/ai/translate/auto-ja/groq/120b');
    setSelect('.translate-source-select', 'zh');
    await flush();
    // Chinese in the pair switches the automatic default model
    // to qwen (see the priority rules below).
    expect(window.location.pathname).toBe('/ai/translate/zh-ja/groq/qwen');
    expect(window.history.length).toBe(before);
  });

  it('tab switches push history; opening a conversation gives it its own URL', async () => {
    await mountAt('/ai/');
    const before = window.history.length;
    tab('依頼').click();
    await flush();
    expect(window.history.length).toBe(before + 1);
    expect(window.location.pathname).toBe('/ai/new/instinct');

    el.querySelector('.nav-menu').click();
    await flush();
    el.querySelector('.request-row').click();
    await flush();
    expect(window.history.length).toBe(before + 2);
    expect(window.location.pathname).toBe('/ai/c1/muse');
    expect(el.textContent).toContain('返信です');
  });

  it('popstate restores the screen and the selections', async () => {
    await mountAt('/ai/translate/ja-zh/muse');
    tab('依頼').click();
    await flush();
    expect(el.querySelector('.composer')).not.toBeNull();

    window.history.pushState(null, '', '/ai/translate/ja-zh/muse');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await flush();
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(el.querySelector('.translate-source-select').value).toBe('ja');
    expect(el.querySelector('.translate-target-select').value).toBe('zh');
    const claudeBtn = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Muse'));
    expect(claudeBtn.classList.contains('active')).toBe(true);
  });

  it('popstate opens the conversation named by the path', async () => {
    await mountAt('/ai/new');
    window.history.pushState(null, '', '/ai/c1');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await flush();
    expect(el.textContent).toContain('返信です');
    expect(tab('依頼').classList.contains('active')).toBe(true);
  });

  it('a thread deep link applies the model from the path over the pref', async () => {
    localStorage.setItem('ai:groq-model:v1', 'openai/gpt-oss-120b');
    await mountAt('/ai/c1/groq/20b');
    expect(el.textContent).toContain('返信です');
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('openai/gpt-oss-20b');
  });
});

describe('translate default model follows the languages', () => {
  it('picks qwen when the target is Chinese and no model is specified', async () => {
    await mountAt('/ai/translate/auto-zh');
    expect(el.querySelector('#translate-model-select').value).toBe('qwen/qwen3.8-27b');
    expect(window.location.pathname).toBe('/ai/translate/auto-zh/groq/qwen');
    // The automatic default does not overwrite the saved preference.
    expect(localStorage.getItem('ai:groq-model:v1')).toBeNull();
  });

  it('picks qwen when the source is Chinese', async () => {
    await mountAt('/ai/translate/zh-ja/groq');
    expect(el.querySelector('#translate-model-select').value).toBe('qwen/qwen3.8-27b');
    expect(window.location.pathname).toBe('/ai/translate/zh-ja/groq/qwen');
  });

  it('an explicit model in the URL wins over the Chinese default', async () => {
    await mountAt('/ai/translate/auto-zh/groq/20b');
    expect(el.querySelector('#translate-model-select').value).toBe('openai/gpt-oss-20b');
    expect(window.location.pathname).toBe('/ai/translate/auto-zh/groq/20b');
  });

  it('the Chinese default wins over the saved preference', async () => {
    localStorage.setItem('ai:groq-model:v1', 'openai/gpt-oss-20b');
    await mountAt('/ai/translate/auto-zh');
    expect(el.querySelector('#translate-model-select').value).toBe('qwen/qwen3.8-27b');
    // ...and the preference itself is left untouched.
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('openai/gpt-oss-20b');
  });

  it('without Chinese, the saved preference is the default', async () => {
    localStorage.setItem('ai:groq-model:v1', 'openai/gpt-oss-20b');
    await mountAt('/ai/translate/auto-en');
    expect(el.querySelector('#translate-model-select').value).toBe('openai/gpt-oss-20b');
    expect(window.location.pathname).toBe('/ai/translate/auto-en/groq/20b');
  });

  it('follows a language change to Chinese while the model is automatic', async () => {
    await mountAt('/ai/');
    expect(el.querySelector('#translate-model-select').value).toBe('openai/gpt-oss-120b');
    setSelect('.translate-target-select', 'zh');
    await flush();
    expect(el.querySelector('#translate-model-select').value).toBe('qwen/qwen3.8-27b');
    expect(window.location.pathname).toBe('/ai/translate/auto-zh/groq/qwen');
    // ...and follows back when Chinese leaves the pair.
    setSelect('.translate-target-select', 'en');
    await flush();
    expect(el.querySelector('#translate-model-select').value).toBe('openai/gpt-oss-120b');
    expect(window.location.pathname).toBe('/ai/translate/auto-en/groq/120b');
  });

  it('keeps an explicitly chosen model across language changes', async () => {
    await mountAt('/ai/translate/auto-zh');
    expect(el.querySelector('#translate-model-select').value).toBe('qwen/qwen3.8-27b');
    setSelect('#translate-model-select', 'openai/gpt-oss-20b');
    await flush();
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('openai/gpt-oss-20b');
    setSelect('.translate-target-select', 'ja');
    await flush();
    expect(el.querySelector('#translate-model-select').value).toBe('openai/gpt-oss-20b');
    expect(window.location.pathname).toBe('/ai/translate/auto-ja/groq/20b');
    setSelect('.translate-target-select', 'zh');
    await flush();
    expect(el.querySelector('#translate-model-select').value).toBe('openai/gpt-oss-20b');
  });
});

describe('legacy query URLs (PR #21) migrate to paths', () => {
  it('?v=list (the removed list screen) falls back to the 翻訳 screen', async () => {
    await mountAt('/ai/?v=list');
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(window.location.pathname).not.toContain('/list');
    expect(window.location.search).toBe('');
  });

  it('restores the translate selections from the query and rewrites to a path', async () => {
    await mountAt('/ai/?v=translate&e=claude&from=ja&to=zh');
    expect(el.querySelector('.translate-source-select').value).toBe('ja');
    expect(el.querySelector('.translate-target-select').value).toBe('zh');
    expect(window.location.pathname).toBe('/ai/translate/ja-zh/muse-slack');
    expect(window.location.search).toBe('');
  });

  it('restores the new-conversation engine and model from the query', async () => {
    await mountAt('/ai/?v=new&e=groq&m=openai/gpt-oss-20b');
    expect(el.querySelector('#chat-model-select').value).toBe('openai/gpt-oss-20b');
    expect(window.location.pathname).toBe('/ai/new/groq/20b');
    expect(window.location.search).toBe('');
  });

  it('applies the model of a legacy thread query URL and drops the query', async () => {
    localStorage.setItem('ai:groq-model:v1', 'openai/gpt-oss-120b');
    await mountAt('/ai/c1?e=groq&m=openai%2Fgpt-oss-20b');
    expect(el.textContent).toContain('返信です');
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('openai/gpt-oss-20b');
    // The thread's own engine (from the server data) rules the path.
    expect(window.location.pathname).toBe('/ai/c1/muse');
    expect(window.location.search).toBe('');
  });

  it('drops the internal ?rv= reload marker once loaded', async () => {
    await mountAt('/ai/new?rv=1234567890');
    expect(el.querySelector('.composer')).not.toBeNull();
    expect(window.location.pathname).toBe('/ai/new/instinct');
    expect(window.location.search).toBe('');
  });
});

describe('legacy /claude path segments migrate to /muse', () => {
  it('rewrites the translate path on load (replace, no new history entry)', async () => {
    const before = window.history.length;
    await mountAt('/ai/translate/ja-zh/claude');
    const muse = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Muse'));
    expect(muse.classList.contains('active')).toBe(true);
    expect(window.location.pathname).toBe('/ai/translate/ja-zh/muse-slack');
    expect(window.history.length).toBe(before + 1); // only mountAt's pushState
  });

  it('rewrites the new-conversation path on load', async () => {
    await mountAt('/ai/new/claude');
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい依頼');
    expect(window.location.pathname).toBe('/ai/new/muse-slack');
  });

  it('rewrites a thread path on load', async () => {
    await mountAt('/ai/c1/claude');
    expect(el.textContent).toContain('返信です');
    expect(window.location.pathname).toBe('/ai/c1/muse');
  });
});
