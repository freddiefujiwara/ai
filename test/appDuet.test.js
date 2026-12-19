import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'vue';
import { buildRouteUrl, parseRoutePath } from '../src/lib/route.js';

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
  deleteAllRequests: vi.fn(),
}));

vi.mock('../src/lib/localDb.js', async (original) => ({
  ...await original(),
  loadOutbox: vi.fn(),
  saveOutbox: vi.fn().mockResolvedValue(undefined),
}));

import App from '../src/App.vue';
import { loadOutbox, saveOutbox } from '../src/lib/localDb.js';
import { ask, answer, listRequests, result } from '../src/lib/api.js';

let app;
let el;
const flush = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
};
const draft = () => el.querySelector('.composer textarea');
const keys = (group) => Array.from(el.querySelectorAll(`[aria-label="${group}"] .engine-option`), (option) =>
  option.firstChild.textContent.trim());
async function mount(path, caps) {
  window.history.replaceState(null, '', path);
  listRequests.mockResolvedValue({ ok: true, requests: [], capabilities: caps });
  app = createApp(App);
  app.mount(el);
  await flush();
}
async function send(text) {
  draft().value = text;
  draft().dispatchEvent(new Event('input'));
  await flush();
  el.querySelector('.composer').dispatchEvent(new Event('submit', { cancelable: true }));
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  window.scrollTo = vi.fn();
  localStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({
    token: 'test-session', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z',
  }));
  localStorage.setItem('ai:seen:v1', '{}');
  el = document.createElement('div');
  document.body.replaceChildren(el);
  loadOutbox.mockResolvedValue([]);
  saveOutbox.mockResolvedValue(undefined);
  result.mockResolvedValue({
    ok: true, id: 'duet-fixture', status: 'pending', round: 1, engine: 'duet',
    messages: [],
  });
});
afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('Duet chat rollout', () => {
  it('enables exactly the four ordered chat options and retains the recipient across sends', async () => {
    ask.mockResolvedValue({ ok: true, id: 'duet-fixture', status: 'pending', engine: 'duet', round: 1 });
    answer.mockResolvedValue({ ok: true, id: 'duet-fixture', status: 'pending', engine: 'duet', round: 2 });
    await mount('/ai/new/instinct', { duet: true });
    expect(keys('相手のAIを選ぶ')).toEqual(['Muse', 'Instinct', 'Groq', 'Duet']);
    el.querySelectorAll('[aria-label="相手のAIを選ぶ"] button')[3].click();
    await flush();
    expect(window.location.pathname).toBe('/ai/new/duet');
    await send('first synthetic request');
    expect(ask).toHaveBeenCalledWith('test-session', 'first synthetic request', 'duet', {});
    expect(window.location.pathname).toBe('/ai/duet-fixture/duet');
    await send('synthetic follow-up');
    expect(answer).toHaveBeenCalledWith('test-session', 'duet-fixture', 'synthetic follow-up', { engine: 'duet' });
  });

  it.each([undefined, { duet: false }, { duet: 'true' }])('fails closed without a true capability (%j)', async (caps) => {
    await mount('/ai/new/duet', caps);
    expect(keys('相手のAIを選ぶ')).toEqual(['Instinct', 'Muse', 'Groq']);
    await send('draft should remain');
    expect(draft().value).toBe('draft should remain');
    expect(ask).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it('holds an existing Duet outbox job without delaying another engine', async () => {
    const duetJob = {
      key: 'd', kind: 'ask', tempId: 'local-duet', text: 'queued duet',
      engine: 'duet', round: 1, attachments: [], createdAt: Date.now() - 2000,
    };
    const instinctJob = {
      ...duetJob, key: 'i', tempId: 'local-instinct', engine: 'instinct',
      text: 'queued instinct', createdAt: Date.now() - 1000,
    };
    loadOutbox.mockResolvedValue([duetJob, instinctJob]);
    ask.mockResolvedValue({ ok: true, id: 'i-fixture', status: 'pending', engine: 'instinct' });
    await mount('/ai/new/duet', undefined);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith('test-session', 'queued instinct', 'instinct', {});
    expect(saveOutbox.mock.calls.at(-1)[0]).toEqual([duetJob]);
  });

  it('accepts deep links for chat but not for translation', async () => {
    const base = '/ai/';
    expect(parseRoutePath('/ai/new/duet', base)).toMatchObject({ view: 'new', engine: 'duet' });
    expect(parseRoutePath('/ai/duet-fixture/duet', base)).toMatchObject({ threadId: 'duet-fixture', engine: 'duet' });
    expect(buildRouteUrl({ base, threadId: 'duet-fixture', engine: 'duet' })).toBe('/ai/duet-fixture/duet');
    expect(parseRoutePath('/ai/translate/ja-en/duet', base)).toMatchObject({ view: 'translate', from: 'ja', to: 'en', engine: null });
    await mount('/ai/translate/ja-en/duet', { duet: true });
    expect(el.querySelector('#translate-model-select')).not.toBeNull();
    expect(Array.from(el.querySelectorAll('.engine-option')).some((e) => e.textContent.includes('Duet'))).toBe(false);
  });

  it('writes explicit Duet discriminators to the GAS ask and answer bodies', async () => {
    const real = await vi.importActual('../src/lib/api.js');
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    const opts = { apiUrl: 'https://example.invalid', fetcher };
    await real.ask('s', 'fixture', 'duet', opts);
    await real.answer('s', 'd', 'fixture', { ...opts, engine: 'duet' });
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      { action: 'ask', sessionToken: 's', prompt: 'fixture', engine: 'duet' },
      { action: 'answer', sessionToken: 's', id: 'd', text: 'fixture', engine: 'duet' },
    ]);
  });
});
