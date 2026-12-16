// 会話の削除は画面から先に消し、サーバーへの依頼は裏で送る。
// 依頼が届く前にページを閉じても失われないことを、本物の IndexedDB
// の振る舞い (fake-indexeddb) で確かめる。全てダミーデータ。
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(), uploadImage: vi.fn(), uploadVideo: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, deleteRequest } from '../src/lib/api.js';
import { closeLocalDb, loadPendingDeletes, savePendingDeletes } from '../src/lib/localDb.js';

const C1 = {
  id: 'c1', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview: '一件目の会話',
};
const C2 = { ...C1, id: 'c2', preview: '二件目の会話' };

let app;
let el;

const items = () => [...el.querySelectorAll('.request-item')];
const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));

async function mountList() {
  app = createApp(App);
  app.mount(el);
  await wait();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await wait();
  el.querySelector('.nav-menu')?.click();
  await wait();
}

beforeEach(() => {
  closeLocalDb();
  globalThis.indexedDB = new IDBFactory();
  window.scrollTo = vi.fn();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...C1 }, { ...C2 }] }));
  deleteRequest.mockImplementation(async () => ({ ok: true }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  closeLocalDb();
  vi.clearAllMocks();
});

describe('削除が失われない', () => {
  it('サーバーの応答前に、未完了の削除を端末へ保存する', async () => {
    deleteRequest.mockImplementation(() => new Promise(() => {})); // 永遠に応答しない
    await mountList();
    expect(items()).toHaveLength(2);
    const first = items().find((li) => li.textContent.includes('一件目の会話'));
    first.querySelector('.danger-btn').click();
    await wait();
    [...first.querySelectorAll('.delete-confirm-actions button')].find((b) => b.textContent.includes('本当に削除')).click();
    await wait();
    expect(items()).toHaveLength(1);
    expect(await loadPendingDeletes()).toEqual(['c1']);
  });

  it('再読み込み後も、保存済みの未完了の削除を一覧から隠して続きを送る', async () => {
    await savePendingDeletes(['c1']);
    await mountList();
    await vi.waitFor(() => expect(deleteRequest).toHaveBeenCalledWith('dummy', 'c1'));
    // サーバーの一覧がまだ c1 を返していても出さない。
    expect(items()).toHaveLength(1);
    expect(items()[0].textContent).toContain('二件目の会話');
    // 送れたので、保存分は空になる。
    await vi.waitFor(async () => expect(await loadPendingDeletes()).toEqual([]));
  });
});
