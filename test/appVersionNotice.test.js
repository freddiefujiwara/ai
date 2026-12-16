// 新しい版の通知 (versionCheck) のコンポーネントテスト。
// versionCheck だけをモックし、実際の App をマウントして、
// 新版があるときだけ画面上部にバーが出ることを固定する
// (reader の appVersionNotice.test.js と同じ流儀)。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(),
  shareLogin: vi.fn(),
  issueShareLink: vi.fn(),
  ask: vi.fn(),
  answer: vi.fn(),
  result: vi.fn(),
  listRequests: vi.fn(async () => ({ ok: true, requests: [] })),
  rename: vi.fn(),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(),
}));

vi.mock('../src/lib/versionCheck.js', () => ({
  detectNewVersion: vi.fn(async () => false),
  buildReloadUrl: vi.fn(() => '/ai/?v=1'),
}));

import App from '../src/App.vue';
import { detectNewVersion } from '../src/lib/versionCheck.js';

let app = null;
let el = null;

const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

async function flushUntil(cond, tries = 50) {
  for (let i = 0; i < tries; i++) {
    await flush();
    if (cond()) return;
  }
  throw new Error('flushUntil: condition not met');
}

function findButton(root, text) {
  return [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
}

async function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.mount(el);
  await flush();
}

beforeEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' })
  );
  localStorage.setItem('ai:seen:v1', '{}');
  vi.clearAllMocks();
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  el = null;
});

describe('新しい版の通知バー', () => {
  it('新版が配信されていたらバーと「更新」ボタンが出る', async () => {
    detectNewVersion.mockResolvedValue(true);
    await mountApp();
    await flushUntil(() => el.querySelector('.update-bar'));
    const bar = el.querySelector('.update-bar');
    expect(bar, '通知バーが出る').toBeTruthy();
    expect(bar.textContent).toContain('新しい版があります');
    expect(findButton(bar, '更新'), 'バーに更新ボタンがある').toBeTruthy();
  });

  it('同じ版ならバーは出ない', async () => {
    detectNewVersion.mockResolvedValue(false);
    await mountApp();
    await flush();
    expect(el.querySelector('.update-bar')).toBeNull();
  });
});
