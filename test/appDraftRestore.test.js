// 下書き退避のコンポーネントテスト。
// 再読み込み前に退避された下書きが、起動時に一度だけ復元される
// ことと、退避が無ければ通常起動で何も出ないことを、実際の App を
// マウントして固定する (appVersionNotice.test.js と同じ流儀)。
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
  buildReloadUrl: vi.fn(() => '/ai/?rv=1'),
}));

import App from '../src/App.vue';

const DRAFT_KEY = 'ai:draft:v1';

let app = null;
let el = null;

const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

async function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.mount(el);
  await flush();
}

function translateTextarea() {
  return el.querySelector('textarea');
}

function setTextareaValue(textarea, value) {
  textarea.value = value;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  sessionStorage.clear();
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

describe('下書きの復元', () => {
  it('退避済みの原文が起動時に戻り、退避データは消える', async () => {
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        saved: true,
        translateInput: '退避された原文',
        draft: '',
        path: window.location.pathname,
      })
    );
    await mountApp();
    expect(translateTextarea().value).toBe('退避された原文');
    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('退避が無ければ通常起動で原文は空のまま', async () => {
    await mountApp();
    expect(translateTextarea().value).toBe('');
  });

  it('saved フラグの無いデータでは復元しない', async () => {
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ translateInput: '出てはいけない文', draft: '', path: window.location.pathname })
    );
    await mountApp();
    expect(translateTextarea().value).toBe('');
  });

  it('退避したパスと違う画面では復元しない', async () => {
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        saved: true,
        translateInput: '出てはいけない文',
        draft: '',
        path: '/ai/list',
      })
    );
    await mountApp();
    expect(translateTextarea().value).toBe('');
    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('ページを離れる直前 (beforeunload) に入力中の原文が退避される', async () => {
    await mountApp();
    setTextareaValue(translateTextarea(), '入力中の原文');
    await flush();
    window.dispatchEvent(new Event('beforeunload'));
    const raw = sessionStorage.getItem(DRAFT_KEY);
    expect(raw).toBeTruthy();
    const saved = JSON.parse(raw);
    expect(saved.saved).toBe(true);
    expect(saved.translateInput).toBe('入力中の原文');
    expect(saved.path).toBe(window.location.pathname);
  });

  it('入力が空なら beforeunload でも退避は残らない', async () => {
    await mountApp();
    window.dispatchEvent(new Event('beforeunload'));
    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  });
});
