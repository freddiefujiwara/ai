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

const groqFake = vi.hoisted(() => ({ chat: vi.fn(), register: vi.fn(), clients: [] }));
vi.mock('../src/lib/groq-direct.js', () => ({
  createGroqDirectClient: vi.fn((opts) => {
    groqFake.clients.push(opts);
    return { chat: groqFake.chat, register: groqFake.register };
  }),
}));

import App from '../src/App.vue';
import { listRequests, ask, result } from '../src/lib/api.js';
import { buildTranslateRequest } from '../src/lib/translate.js';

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
  listRequests.mockImplementation(async () => ({ ok: true, requests: [] }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

// The translate panel is the default screen: mounting the app with
// a session lands on it directly (no list-view button involved).
async function mountAndOpenPanel() {
  app = createApp(App);
  app.mount(el);
  await flush();
  expect(el.querySelector('.translate-input')).not.toBeNull();
}

function setInput(text) {
  const ta = el.querySelector('.translate-input');
  ta.value = text;
  ta.dispatchEvent(new Event('input'));
}

function setSelect(selector, value) {
  const sel = el.querySelector(selector);
  sel.value = value;
  sel.dispatchEvent(new Event('change'));
}

describe('translate panel', () => {
  it('is the default screen under the 翻訳 tab, has no back-to-list button, and the logo leads back to it', async () => {
    await mountAndOpenPanel();

    // No per-screen way back: navigation is the tab bar and the logo.
    const back = [...el.querySelectorAll('button')].find((b) => b.textContent.includes('一覧に戻る'));
    expect(back).toBeUndefined();

    // The header tabs offer 翻訳 / 依頼, 翻訳 active.
    const tabs = [...el.querySelectorAll('.nav-tabs button')];
    expect(tabs.map((b) => b.textContent.trim())).toEqual(['翻訳', '依頼']);
    expect(tabs[0].classList.contains('active')).toBe(true);

    // The 一覧 tab shows the list; the 翻訳 tab reopens the panel.
    tabs[1].click();
    await flush();
    expect(el.querySelector('.translate-input')).toBeNull();
    expect(tabs[1].classList.contains('active')).toBe(true);
    tabs[0].click();
    await flush();
    expect(el.querySelector('.translate-input')).not.toBeNull();

    // From the list, the logo (top) also leads back to the panel.
    tabs[1].click();
    await flush();
    el.querySelector('.brand').click();
    await flush();
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(tabs[0].classList.contains('active')).toBe(true);
  });

  it('opens with auto-detect source, a target select and two panes; detection is shown', async () => {
    await mountAndOpenPanel();

    const source = el.querySelector('.translate-source-select');
    const target = el.querySelector('.translate-target-select');
    expect(source).not.toBeNull();
    expect(target).not.toBeNull();
    expect(source.value).toBe('auto');
    expect([...source.options].map((o) => o.textContent)).toEqual(['言語を検出する', '日本語', '英語', '中国語']);
    expect([...target.options].map((o) => o.textContent)).toEqual(['日本語', '英語', '中国語']);
    expect(target.value).toBe('en');
    expect(el.querySelector('.translate-input')).not.toBeNull();
    expect(el.querySelector('.translate-output')).not.toBeNull();
    expect(el.querySelector('.translate-detected')?.classList.contains('is-empty')).toBe(true);

    // The panel's engine defaults to Groq (unlike the chat side).
    const options = [...el.querySelectorAll('.engine-option')];
    const groq = options.find((b) => b.textContent.includes('Groq'));
    const claude = options.find((b) => b.textContent.includes('Muse'));
    expect(groq.classList.contains('active')).toBe(true);
    expect(groq.getAttribute('aria-pressed')).toBe('true');
    expect(claude.classList.contains('active')).toBe(false);

    setInput('Hello, this is a test.');
    await flush();
    expect(el.querySelector('.translate-detected')?.textContent).toContain('検出：英語');
  });

  it('swap fixes the detected language as the source and exchanges the pair', async () => {
    await mountAndOpenPanel();
    setInput('Hello, this is a test.');
    await flush();
    setSelect('.translate-target-select', 'zh');
    await flush();

    el.querySelector('.swap-btn').click();
    await flush();
    expect(el.querySelector('.translate-source-select').value).toBe('zh');
    expect(el.querySelector('.translate-target-select').value).toBe('en');
  });

  it('sends via ask, shows a translating state, then puts the reply in the output pane', async () => {
    const original = 'これはテストです。';
    const sent = buildTranslateRequest(original, { target: 'zh' });
    ask.mockImplementation(async () => ({ ok: true, id: 't1', status: 'pending', engine: 'Muse' }));
    let calls = 0;
    result.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: true, id: 't1', status: 'pending', round: 1, title: '',
          messages: [{ round: 1, direction: 'out', text: sent, at: '2026-11-25T01:00:00.000Z' }],
        };
      }
      return {
        ok: true, id: 't1', status: 'replied', round: 1, title: '',
        messages: [
          { round: 1, direction: 'out', text: sent, at: '2026-11-25T01:00:00.000Z' },
          { round: 1, direction: 'in', text: '这是测试。', at: '2026-11-25T01:05:00.000Z' },
        ],
      };
    });
    await mountAndOpenPanel();
    setSelect('.translate-target-select', 'zh');
    setInput(original);
    await flush();

    el.querySelector('.translate-actions .primary-btn').click();
    await flush();

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][1]).toBe(sent);
    // The panel default engine is Groq.
    expect(ask.mock.calls[0][2]).toBe('groq');
    const output = el.querySelector('.translate-output');
    expect(output.textContent).toContain('翻訳中');

    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(output.textContent).toContain('这是测试。');
    expect(output.textContent).not.toContain('翻訳中');
  });

  it('honours a fixed source language and switching the engine to Muse (Slack); swap moves the translation into the input', async () => {
    const original = '固定の原文です';
    ask.mockImplementation(async () => ({ ok: true, id: 't2', status: 'replied', engine: 'Muse' }));
    result.mockImplementation(async () => ({
      ok: true, id: 't2', status: 'replied', round: 1, title: '',
      messages: [
        { round: 1, direction: 'out', text: buildTranslateRequest(original, { source: 'ja', target: 'en' }), at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: 'Translated text.', at: '2026-11-25T01:05:00.000Z' },
      ],
    }));
    await mountAndOpenPanel();

    const claudeOption = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Muse'));
    claudeOption.click();
    await flush();
    setSelect('.translate-source-select', 'ja');
    setInput(original);
    await flush();

    el.querySelector('.translate-actions .primary-btn').click();
    await flush();

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][1]).toBe(buildTranslateRequest(original, { source: 'ja', target: 'en' }));
    expect(ask.mock.calls[0][2]).toBe('muse-slack');
    expect(el.querySelector('.translate-output').textContent).toContain('Translated text.');

    // Swap: en <-> ja, and the translation becomes the new input.
    el.querySelector('.swap-btn').click();
    await flush();
    expect(el.querySelector('.translate-source-select').value).toBe('en');
    expect(el.querySelector('.translate-target-select').value).toBe('ja');
    expect(el.querySelector('.translate-input').value).toBe('Translated text.');
    expect(el.querySelector('.translate-output').textContent).not.toContain('Translated text.');
  });

  it('shows a timeout message when the backing conversation times out', async () => {
    ask.mockImplementation(async () => ({ ok: true, id: 't3', status: 'pending', engine: 'Muse' }));
    result.mockImplementation(async () => ({
      ok: true, id: 't3', status: 'timeout', round: 1, title: '',
      messages: [{ round: 1, direction: 'out', text: 'x', at: '2026-11-25T01:00:00.000Z' }],
    }));
    await mountAndOpenPanel();
    setInput('タイムアウトの確認です');
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();
    expect(el.querySelector('.translate-output').textContent).toContain('10分経っても返信がありませんでした');
  });

  it('offers Instinct and keeps polling past its acknowledgement until the translation lands', async () => {
    const original = '本回答を待つ原文です';
    const sent = buildTranslateRequest(original, { target: 'en' });
    ask.mockImplementation(async () => ({ ok: true, id: 't7', status: 'pending', engine: 'instinct' }));
    let calls = 0;
    result.mockImplementation(async () => {
      calls += 1;
      const messages = [
        { round: 1, direction: 'out', text: sent, at: '2026-12-08T10:00:00.000Z' },
      ];
      if (calls >= 2) {
        messages.push({ round: 1, direction: 'in', text: '確認します。', at: '2026-12-08T10:00:10.000Z' });
      }
      if (calls >= 3) {
        messages.push({ round: 1, direction: 'in', text: 'The real translation.', at: '2026-12-08T10:02:00.000Z' });
      }
      return {
        ok: true, id: 't7', status: calls === 1 ? 'pending' : 'replied', round: 1, title: '',
        messages,
      };
    });
    await mountAndOpenPanel();

    const instinctOption = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Instinct'));
    expect(instinctOption).not.toBeUndefined();
    instinctOption.click();
    await flush();
    expect(instinctOption.classList.contains('active')).toBe(true);
    // No Groq model select for instinct.
    expect(el.querySelector('#translate-model-select')).toBeNull();

    setInput(original);
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][1]).toBe(sent);
    expect(ask.mock.calls[0][2]).toBe('instinct');
    expect(ask.mock.calls[0][3]).toEqual({ kind: 'translate', timeoutMs: 90000 });
    const output = el.querySelector('.translate-output');
    expect(output.textContent).toContain('翻訳中');

    // The acknowledgement shows first, but polling continues.
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(output.textContent).toContain('確認します。');

    // The real answer replaces it on the slower replied interval
    // (60s, raised from 15s to cut UrlFetch consumption).
    await vi.advanceTimersByTimeAsync(15000);
    await flush();
    expect(output.textContent).toContain('確認します。');
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(output.textContent).toContain('The real translation.');
    expect(output.textContent).not.toContain('確認します。');
  });

  it.skip('does not poll while the tab is hidden and polls immediately on return', async () => {
    const original = '非表示タブの確認です';
    const sent = buildTranslateRequest(original, { target: 'en' });
    ask.mockImplementation(async () => ({ ok: true, id: 't7-hidden', status: 'pending', engine: 'Muse' }));
    let calls = 0;
    let ready = false;
    result.mockImplementation(async () => {
      calls += 1;
      return {
        ok: true, id: 't7-hidden', status: ready ? 'replied' : 'pending', round: 1, title: '',
        messages: [
          { round: 1, direction: 'out', text: sent, at: '2026-12-27T10:00:00.000Z' },
          ...(ready ? [{ round: 1, direction: 'in', text: 'Visible again.', at: '2026-12-27T10:01:00.000Z' }] : []),
        ],
      };
    });
    await mountAndOpenPanel();
    setInput(original);
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();
    const initialCalls = calls;
    expect(initialCalls).toBeGreaterThan(0);

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(calls).toBe(initialCalls);
    expect(el.querySelector('.translate-output').textContent).toContain('翻訳中');

    ready = true;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(calls).toBe(initialCalls + 1);
    expect(el.querySelector('.translate-output').textContent).toContain('Visible again.');
    delete document.visibilityState;
  });

  it('keeps polling when result fetching fails temporarily, instead of erroring at once', async () => {
    const original = '取得失敗から回復する原文です';
    const sent = buildTranslateRequest(original, { target: 'en' });
    ask.mockImplementation(async () => ({ ok: true, id: 't8', status: 'pending', engine: 'Muse' }));
    let calls = 0;
    result.mockImplementation(async () => {
      calls += 1;
      if (calls <= 2) throw new Error('HTTP 500');
      return {
        ok: true, id: 't8', status: 'replied', round: 1, title: '',
        messages: [
          { round: 1, direction: 'out', text: sent, at: '2026-12-10T10:00:00.000Z' },
          { round: 1, direction: 'in', text: 'Recovered translation.', at: '2026-12-10T10:00:05.000Z' },
        ],
      };
    });
    await mountAndOpenPanel();
    const claudeOption = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Muse'));
    claudeOption.click();
    await flush();
    setInput(original);
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();

    const output = el.querySelector('.translate-output');
    expect(output.textContent).toContain('翻訳中');
    expect(output.textContent).not.toContain('翻訳できませんでした');

    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(output.textContent).not.toContain('翻訳できませんでした');

    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(output.textContent).toContain('Recovered translation.');
  });

  it('recovers from history when the ask response is lost but the translation completed', async () => {
    const original = '応答が失われる原文です';
    const sent = buildTranslateRequest(original, { target: 'zh' });
    const createdAt = new Date().toISOString();
    let asked = false;
    ask.mockImplementation(async () => {
      asked = true;
      throw new Error('HTTP 500');
    });
    listRequests.mockImplementation(async (token, opts) => {
      if (opts && opts.kind === 'translate') {
        return {
          ok: true,
          requests: asked ? [{
            id: 't9', status: 'replied', round: 1,
            created_at: createdAt, last_activity_at: createdAt,
            title: '', preview: sent,
          }] : [],
        };
      }
      return { ok: true, requests: [] };
    });
    result.mockImplementation(async (token, id) => ({
      ok: true, id, status: 'replied', round: 1, title: '',
      messages: [
        { round: 1, direction: 'out', text: sent, at: createdAt },
        { round: 1, direction: 'in', text: '恢复的译文。', at: createdAt },
      ],
    }));
    await mountAndOpenPanel();
    const instinctOption = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Instinct'));
    instinctOption.click();
    await flush();
    setSelect('.translate-target-select', 'zh');
    setInput(original);
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();
    await flush();

    expect(ask).toHaveBeenCalledTimes(1);
    const output = el.querySelector('.translate-output');
    expect(output.textContent).toContain('恢复的译文。');
    expect(output.textContent).not.toContain('翻訳できませんでした');
    // History details for replied rows use the fast stored-only read.
    const detailCalls = result.mock.calls.filter((c) => c[1] === 't9');
    expect(detailCalls.length).toBeGreaterThanOrEqual(1);
    expect(detailCalls[0][2]).toEqual({ collect: false, timeoutMs: 90000 });
  });
});

describe('translate via direct Groq calls', () => {
  it('shows the direct answer at once and registers it in the background, without the ask flow', async () => {
    groqFake.chat.mockImplementation(async () => 'Direct translation.');
    groqFake.register.mockImplementation(async () => ({ ok: true, id: 'r1', status: 'replied' }));
    await mountAndOpenPanel();
    setInput('直接呼び出しの確認です');
    await flush();

    el.querySelector('.translate-actions .primary-btn').click();
    await flush();

    const output = el.querySelector('.translate-output');
    expect(output.textContent).toContain('Direct translation.');
    expect(output.textContent).not.toContain('翻訳中');
    // No ask flow and no result round-trip on the direct path.
    expect(ask).not.toHaveBeenCalled();
    expect(result).not.toHaveBeenCalled();
    // The client is built for this app, against the configured API.
    expect(groqFake.clients.length).toBeGreaterThan(0);
    expect(groqFake.clients[0].app).toBe('ai');
    expect(groqFake.clients[0].sessionToken).toBe('dummy');
    expect(groqFake.chat).toHaveBeenCalledTimes(1);
    expect(groqFake.chat.mock.calls[0][0]).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: [{ role: 'user', content: buildTranslateRequest('直接呼び出しの確認です', { target: 'en' }) }],
    });
    // The result is registered with ai-gas in the background, marked
    // as a translation (kind) so it lands in the translate history
    // rather than the chat list (the module adds sessionToken / app /
    // engine).
    expect(groqFake.register).toHaveBeenCalledTimes(1);
    expect(groqFake.register.mock.calls[0][0]).toEqual({
      model: 'openai/gpt-oss-120b',
      prompt: buildTranslateRequest('直接呼び出しの確認です', { target: 'en' }),
      answer: 'Direct translation.',
      kind: 'translate',
    });
  });

  it('keeps the translation on screen even when register fails', async () => {
    groqFake.chat.mockImplementation(async () => 'Kept translation.');
    groqFake.register.mockImplementation(async () => { throw new Error('HTTP 500'); });
    await mountAndOpenPanel();
    setInput('登録が失敗するケースです');
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();
    expect(el.querySelector('.translate-output').textContent).toContain('Kept translation.');
    expect(ask).not.toHaveBeenCalled();
  });

  it('falls back to the ask flow when the direct call fails', async () => {
    groqFake.chat.mockImplementation(async () => { throw new Error('groq HTTP 429'); });
    ask.mockImplementation(async () => ({ ok: true, id: 't5', status: 'replied', engine: 'groq' }));
    result.mockImplementation(async () => ({
      ok: true, id: 't5', status: 'replied', round: 1, title: '',
      messages: [
        { round: 1, direction: 'out', text: 'x', at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: 'Fallback translation.', at: '2026-11-25T01:00:05.000Z' },
      ],
    }));
    await mountAndOpenPanel();
    setInput('フォールバックの確認です');
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(groqFake.register).not.toHaveBeenCalled();
    expect(el.querySelector('.translate-output').textContent).toContain('Fallback translation.');
  });

  it('falls back to ask and shows its answer at once when the direct path is unavailable', async () => {
    groqFake.chat.mockImplementation(async () => { throw new Error('groq_key_unavailable'); });
    ask.mockImplementation(async () => ({
      ok: true, id: 't6', status: 'replied', engine: 'groq', answer: 'Answer from ask.',
    }));
    await mountAndOpenPanel();
    setInput('鍵が取れないケースです');
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    // The ask response carries the answer, so no result round-trip either.
    expect(result).not.toHaveBeenCalled();
    expect(el.querySelector('.translate-output').textContent).toContain('Answer from ask.');
  });
});

describe('translate history section', () => {
  const T1_PROMPT = buildTranslateRequest('おはようございます。', { source: 'ja', target: 'en' });
  const T2_PROMPT = buildTranslateRequest('Hello, history.', { target: 'ja' });
  const HISTORY_ITEMS = [
    {
      id: 'th1', status: 'replied', round: 1,
      created_at: '2026-11-25T12:00:00.000Z', last_activity_at: '2026-11-25T12:05:00.000Z',
      title: '', preview: T1_PROMPT,
    },
    {
      id: 'th2', status: 'replied', round: 1,
      created_at: '2026-11-24T12:00:00.000Z', last_activity_at: '2026-11-24T12:05:00.000Z',
      title: '', preview: T2_PROMPT,
    },
  ];
  const HISTORY_MESSAGES = {
    th1: [
      { round: 1, direction: 'out', text: T1_PROMPT, at: '2026-11-25T12:00:00.000Z' },
      { round: 1, direction: 'in', text: 'Good morning.', at: '2026-11-25T12:05:00.000Z' },
    ],
    th2: [
      { round: 1, direction: 'out', text: T2_PROMPT, at: '2026-11-24T12:00:00.000Z' },
      { round: 1, direction: 'in', text: 'こんにちは、履歴。', at: '2026-11-24T12:05:00.000Z' },
    ],
  };

  function mockHistoryLists(translateItems) {
    listRequests.mockImplementation(async (token, opts) => {
      if (opts && opts.kind === 'translate') return { ok: true, requests: translateItems };
      return { ok: true, requests: [] };
    });
    result.mockImplementation(async (token, id) => ({
      ok: true, id, status: 'replied', round: 1, title: '',
      messages: HISTORY_MESSAGES[id] || [],
    }));
  }

  it('fetches with kind=translate and renders original, translation, language pair and date', async () => {
    mockHistoryLists(HISTORY_ITEMS);
    await mountAndOpenPanel();

    // The history fetch is separate from the main list fetch.
    const kindCalls = listRequests.mock.calls.filter((c) => c[1] && c[1].kind === 'translate');
    expect(kindCalls.length).toBeGreaterThanOrEqual(1);
    expect(kindCalls[0][0]).toBe('dummy');

    const rows = [...el.querySelectorAll('.translate-history-row')];
    expect(rows).toHaveLength(2);
    // Newest first (the order the API returned).
    expect(rows[0].querySelector('.th-original').textContent).toContain('おはようございます。');
    expect(rows[0].querySelector('.th-translated').textContent).toContain('Good morning.');
    expect(rows[0].querySelector('.th-meta').textContent).toContain('日本語→英語');
    expect(rows[0].querySelector('.th-meta').textContent).toContain('2026/11/25');
    // Auto-detected source: the pair is filled from the text itself.
    expect(rows[1].querySelector('.th-original').textContent).toContain('Hello, history.');
    expect(rows[1].querySelector('.th-translated').textContent).toContain('こんにちは、履歴。');
    expect(rows[1].querySelector('.th-meta').textContent).toContain('英語→日本語');
  });

  it('loads a clicked entry back into the panes without opening the thread view', async () => {
    mockHistoryLists(HISTORY_ITEMS);
    await mountAndOpenPanel();

    const rows = [...el.querySelectorAll('.translate-history-row')];
    rows[0].click();
    await flush();

    expect(el.querySelector('.translate-input').value).toBe('おはようございます。');
    expect(el.querySelector('.translate-output').textContent).toContain('Good morning.');
    expect(el.querySelector('.translate-source-select').value).toBe('ja');
    expect(el.querySelector('.translate-target-select').value).toBe('en');
    // Still on the translate screen: no chat bubbles, panel intact.
    expect(el.querySelector('.bubble')).toBeNull();
    expect(el.querySelector('.translate-input')).not.toBeNull();
  });

  it('keeps ordinary chats out of the history even when the backend returns everything (pre-kind backend)', async () => {
    const mixed = [
      {
        id: 'c9', status: 'replied', round: 1,
        created_at: '2026-11-25T13:00:00.000Z', last_activity_at: '2026-11-25T13:00:00.000Z',
        title: '', preview: '普通の会話のプレビュー',
      },
      HISTORY_ITEMS[0],
    ];
    // Old backend: kind is ignored, the same full list comes back.
    listRequests.mockImplementation(async () => ({ ok: true, requests: mixed }));
    result.mockImplementation(async (token, id) => ({
      ok: true, id, status: 'replied', round: 1, title: '',
      messages: HISTORY_MESSAGES[id] || [],
    }));
    await mountAndOpenPanel();

    const rows = [...el.querySelectorAll('.translate-history-row')];
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector('.th-original').textContent).toContain('おはようございます。');
  });

  it('shows the empty note before any translation exists', async () => {
    await mountAndOpenPanel();
    expect(el.querySelector('.translate-history')).not.toBeNull();
    expect(el.querySelector('.translate-history').textContent).toContain('まだ翻訳履歴がありません');
    expect(el.querySelector('.translate-history-row')).toBeNull();
  });

  it('adds the new translation to the history once the direct register lands', async () => {
    let translateItems = [];
    listRequests.mockImplementation(async (token, opts) => {
      if (opts && opts.kind === 'translate') return { ok: true, requests: translateItems };
      return { ok: true, requests: [] };
    });
    result.mockImplementation(async (token, id) => ({
      ok: true, id, status: 'replied', round: 1, title: '',
      messages: [
        { round: 1, direction: 'out', text: buildTranslateRequest('履歴に増える原文です', { target: 'en' }), at: '2026-11-25T12:00:00.000Z' },
        { round: 1, direction: 'in', text: 'Direct translation.', at: '2026-11-25T12:00:05.000Z' },
      ],
    }));
    groqFake.chat.mockImplementation(async () => 'Direct translation.');
    groqFake.register.mockImplementation(async () => {
      translateItems = [{
        id: 'r1', status: 'replied', round: 1,
        created_at: '2026-11-25T12:00:00.000Z', last_activity_at: '2026-11-25T12:00:05.000Z',
        title: '', preview: buildTranslateRequest('履歴に増える原文です', { target: 'en' }),
      }];
      return { ok: true, id: 'r1', status: 'replied' };
    });
    await mountAndOpenPanel();
    expect(el.querySelector('.translate-history-row')).toBeNull();

    setInput('履歴に増える原文です');
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();
    await flush();

    expect(el.querySelector('.translate-output').textContent).toContain('Direct translation.');
    const rows = [...el.querySelectorAll('.translate-history-row')];
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector('.th-original').textContent).toContain('履歴に増える原文です');
    expect(rows[0].querySelector('.th-translated').textContent).toContain('Direct translation.');
  });
});

describe('translate requests in the chat history', () => {
  it('shows only the original text in the own bubble and the thread title', async () => {
    const original = '履歴に残る原文です';
    const sent = buildTranslateRequest(original, { target: 'en' });
    listRequests.mockImplementation(async () => ({
      ok: true,
      requests: [{
        id: 'h1', status: 'replied', round: 1,
        created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:05:00.000Z',
        title: '', preview: sent,
      }],
    }));
    result.mockImplementation(async () => ({
      ok: true, id: 'h1', status: 'replied', round: 1, title: '',
      messages: [
        { round: 1, direction: 'out', text: sent, at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: 'Original text in history.', at: '2026-11-25T01:05:00.000Z' },
      ],
    }));
    app = createApp(App);
    app.mount(el);
    await flush();
    // Go to the list via the 一覧 tab (the default screen is the translate panel).
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    el.querySelector('.request-row').click();
    await flush();

    const out = [...el.querySelectorAll('.bubble')].find((b) => b.classList.contains('out'));
    expect(out.textContent).toContain(original);
    expect(out.textContent).not.toContain('訳文のみ');
    expect(el.querySelector('.thread-title')?.textContent).toContain(original);
  });

  it('shows a model select while the engine is groq and sends the chosen model', async () => {
    // The direct path is unavailable here, so the panel uses ask and
    // the chosen model must ride along on it.
    groqFake.chat.mockImplementation(async () => { throw new Error('groq_key_unavailable'); });
    ask.mockImplementation(async () => ({ ok: true, id: 't9', status: 'replied', engine: 'groq' }));
    result.mockImplementation(async () => ({
      ok: true, id: 't9', status: 'replied', round: 1, title: '',
      messages: [
        { round: 1, direction: 'out', text: 'x', at: '2026-11-25T01:00:00.000Z' },
        { round: 1, direction: 'in', text: 'Translated.', at: '2026-11-25T01:00:05.000Z' },
      ],
    }));
    await mountAndOpenPanel();

    // The panel defaults to Groq, so the model select is visible.
    const select = el.querySelector('#translate-model-select');
    expect(select).not.toBeNull();
    expect(select.value).toBe('openai/gpt-oss-120b');

    // Switching the engine to Muse hides it.
    const claudeOption = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Muse'));
    claudeOption.click();
    await flush();
    expect(el.querySelector('#translate-model-select')).toBeNull();
    const groqOption = [...el.querySelectorAll('.engine-option')]
      .find((b) => b.textContent.includes('Groq'));
    groqOption.click();
    await flush();

    setSelect('#translate-model-select', 'openai/gpt-oss-20b');
    setInput('モデル選択の確認です');
    await flush();
    el.querySelector('.translate-actions .primary-btn').click();
    await flush();

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][2]).toBe('groq');
    expect(ask.mock.calls[0][3]).toEqual({ model: 'openai/gpt-oss-20b', kind: 'translate', timeoutMs: 90000 });
    expect(localStorage.getItem('ai:groq-model:v1')).toBe('openai/gpt-oss-20b');
  });
});
