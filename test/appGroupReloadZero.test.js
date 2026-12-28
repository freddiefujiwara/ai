// 独立検証 (07 先行準備): 画面再読込で「Slack 呼び出しを起こす GAS 経路」を踏まないこと。
// GAS 側では group_read（collect 経路）と result?collect=1 が Slack を呼ぶ。
// ここではブラウザが再読込時に出す API アクションだけを見る（実 Slack も本番 GAS も使わない）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', async (actual) => ({
  ...await actual(),
  listRequests: vi.fn(),
  postJson: vi.fn(),
  deleteRequest: vi.fn(),
  uploadImage: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, postJson } from '../src/lib/api.js';

let vm;
let host;
let visibilitySpy;
const sessionToken = 'fixture-owner';
const book = { id: 'book', title: 'ブログ', updatedAt: '2026-12-19T08:00:00Z' };
const now = '2026-12-19T08:01:00Z';
const settle = async () => { for (let n = 0; n < 4; n++) await vi.advanceTimersByTimeAsync(0); };

// ブラウザが出した API アクション（Slack を呼ぶ経路の検出用）。
const actions = () => postJson.mock.calls.map(([body]) => String(body?.action || ''));
const slackTriggering = () => actions().filter((a) => a === 'group_read' || a === 'result');

function mockApi() {
  listRequests.mockImplementation(async () => ({
    ok: true,
    requests: [{
      id: book.id, title: book.title, engine: 'group', status: 'replied', round: 1,
      created_at: book.updatedAt, last_activity_at: book.updatedAt, preview: '',
    }],
    capabilities: { groupChat: true },
  }));
  postJson.mockImplementation(async (body) => {
    switch (body.action) {
      case 'group_list': return { ok: true, groups: [book] };
      case 'group_snapshot':
        return { ok: true, group: book, messages: [{ id: '1797670000.000001', author: 'user', text: '@Duet 既存', createdAt: now }] };
      case 'group_read':
        return { ok: true, group: book, messages: [{ id: '1797670000.000001', author: 'user', text: '@Duet 既存', createdAt: now }] };
      default: throw Error('unexpected API action: ' + body.action);
    }
  });
}

async function mount(path) {
  window.history.replaceState(null, '', path);
  vm = createApp(App);
  vm.mount(host);
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('crypto', {
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    subtle: { digest: async (_algorithm, bytes) => createHash('sha256').update(bytes).digest() },
  });
  vi.useFakeTimers();
  visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  window.scrollTo = vi.fn();
  window.matchMedia = (q) => ({ matches: q.includes('900px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: sessionToken, role: 'owner', expiresAt: '2999-01-01T00:00:00Z' }));
  host = document.createElement('div');
  document.body.replaceChildren(host);
});

afterEach(() => {
  vm?.unmount();
  vm = null;
  vi.useRealTimers();
  delete window.matchMedia;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('画面再読込の GAS 外部呼び出し（フロント側）', () => {
  it('グループを開き直しても、Slack を呼ぶ action を出さない', async () => {
    mockApi();
    await mount('/ai/book/group');
    // 何も読んでいないならテストが空振りになるので、読み取り自体は出ていること。
    expect(actions().length).toBeGreaterThan(0);
    expect(slackTriggering()).toEqual([]);
  });

  it('画面が非表示の間は、再読込もポーリングも Slack を呼ぶ action を出さない', async () => {
    visibilitySpy.mockReturnValue('hidden');
    mockApi();
    await mount('/ai/book/group');
    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(slackTriggering()).toEqual([]);
  });
});
