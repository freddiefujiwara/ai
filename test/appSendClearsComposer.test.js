// 送信した時点で入力欄と添付プレビューがその場で空になり、
// 送信中の二重送信が起きないこと、失敗時に入力が戻ることを
// 検証する (iPhone で「送信したのに文と画像がフォームに残り、
// もう一度送ってしまった」報告の再現と修正)。全てダミーデータ。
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
  uploadImage: vi.fn(),
  uploadVideo: vi.fn(),
}));

vi.mock('../src/lib/attachImage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    shrinkImage: vi.fn(async (file) => ({
      name: file.name, contentType: file.type, dataBase64: 'QUJD',
    })),
  };
});

import App from '../src/App.vue';
import { ask, answer, result, listRequests, uploadImage, uploadVideo } from '../src/lib/api.js';

const mk = (id, preview, engine) => ({
  id, status: 'replied', round: 1, engine: engine || 'Muse',
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview,
});

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

const png = (name) => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });

function drop(files) {
  const form = el.querySelector('.composer');
  const evt = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(evt, 'dataTransfer', { value: { files } });
  form.dispatchEvent(evt);
}

async function dropAndSettle(files) {
  drop(files);
  for (let i = 0; i < 6; i += 1) await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  localStorage.setItem('ai:seen:v1', '{}');
  window.URL.createObjectURL = vi.fn(() => 'blob:dummy-preview');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [mk('c1', '質問A', 'instinct')] }));
  result.mockImplementation(async (_t, id) => ({
    ok: true, id, status: 'replied', round: 1, title: '', engine: 'instinct',
    messages: [{ round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' }],
  }));
  uploadImage.mockImplementation(async (_t, image) => ({
    ok: true,
    attachment: {
      name: image.name,
      url: `https://lh3.googleusercontent.com/d/${image.name}`,
      fileId: `fid-${image.name}`,
      contentType: image.contentType,
    },
  }));
  uploadVideo.mockImplementation(async (_t, file) => ({
    ok: true,
    attachment: { name: file.name, url: 'https://drive.google.com/file/d/fid/view', fileId: 'fid-v', contentType: file.type },
  }));
  ask.mockImplementation(async () => ({ ok: true, id: 'new-1', status: 'pending', round: 1, engine: 'Muse' }));
  answer.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'pending', round: 2 }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mount() {
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
}

async function openNewRequest() {
  if (!el.querySelector('.new-request')) { el.querySelector('.nav-menu')?.click(); await flush(); }
  el.querySelector('.new-request').click();
  await flush();
}

async function openRow(i) {
  if (!el.querySelector('.request-row')) { el.querySelector('.nav-menu')?.click(); await flush(); }
  el.querySelectorAll('.request-row')[i].click();
  await flush();
}

function typeText(t) {
  const ta = el.querySelector('.composer textarea');
  ta.value = t;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

function submit() {
  el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

describe('送信と入力欄', () => {
  it('新しい会話: 送信した時点で文と添付が入力欄から消え、応答後も戻らない', async () => {
    let resolveAsk;
    ask.mockImplementation(() => new Promise((res) => { resolveAsk = res; }));
    await mount();
    await openNewRequest();
    await dropAndSettle([png('a.png')]);
    typeText('この画面を見て');
    await flush();
    submit();
    await flush();
    // サーバーの応答を待たず、その場で入力欄は空になる。
    expect(el.querySelector('.composer textarea').value).toBe('');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
    resolveAsk({ ok: true, id: 'new-1', status: 'pending', round: 1, engine: 'Muse' });
    for (let i = 0; i < 10; i += 1) await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.composer textarea').value).toBe('');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
    // 新しい依頼を開き直しても、送った文は復活しない。
    await openNewRequest();
    expect(el.querySelector('.composer textarea').value).toBe('');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
  });

  it('既存の会話: 送信した時点で文と添付が入力欄から消える', async () => {
    await mount();
    await openRow(0);
    await dropAndSettle([png('a.png')]);
    typeText('この画面を見て');
    await flush();
    submit();
    await flush();
    expect(el.querySelector('.composer textarea').value).toBe('');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
    for (let i = 0; i < 10; i += 1) await flush();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.composer textarea').value).toBe('');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
  });

  it('送信中にもう一度送信しても、1回しか送られない', async () => {
    let resolveAsk;
    ask.mockImplementation(() => new Promise((res) => { resolveAsk = res; }));
    await mount();
    await openNewRequest();
    await dropAndSettle([png('a.png')]);
    typeText('この画面を見て');
    await flush();
    submit();
    await flush();
    submit();
    await flush();
    resolveAsk({ ok: true, id: 'new-1', status: 'pending', round: 1, engine: 'Muse' });
    for (let i = 0; i < 10; i += 1) await flush();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('送信に失敗したら文と添付が入力欄へ戻る', async () => {
    ask.mockImplementation(async () => { throw new Error('network'); });
    await mount();
    await openNewRequest();
    await dropAndSettle([png('a.png')]);
    typeText('この画面を見て');
    await flush();
    submit();
    for (let i = 0; i < 10; i += 1) await flush();
    // 自動再送 (2s, 4s, 8s, 16s) がすべて失敗すると、文と添付が入力欄へ戻る。
    for (const ms of [2000, 4000, 8000, 16000]) {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    }
    expect(el.querySelector('.composer textarea').value).toBe('この画面を見て');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(1);
    expect(el.querySelector('.thread-screen .send-failed').textContent).toContain('送信できませんでした');
    // 入力が戻っているので、そのままもう一度送れる。
    ask.mockImplementation(async () => ({ ok: true, id: 'new-1', status: 'pending', round: 1, engine: 'Muse' }));
    submit();
    for (let i = 0; i < 10; i += 1) await flush();
    // 5回の自動再送 + 手動の再送で、計6回送ったことになる。
    expect(ask).toHaveBeenCalledTimes(6);
    expect(el.querySelector('.composer textarea').value).toBe('');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
  });
});
