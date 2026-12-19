import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'vue';
import { buildRouteUrl, parseRoutePath } from '../src/lib/route.js';

vi.mock('../src/lib/attachImage.js', async (actual) => ({
  ...await actual(),
  shrinkImage: async (file) => ({ name: file.name, contentType: file.type, dataBase64: 'eA==' }),
}));

vi.mock('../src/lib/api.js', async (actual) => ({
  ...await actual(),
  listRequests: vi.fn(),
  postJson: vi.fn(),
  uploadImage: vi.fn(),
}));

import App from '../src/App.vue';
import { listRequests, postJson, uploadImage } from '../src/lib/api.js';
import { driveAttachmentHref } from '../src/lib/groupChat.js';

let vm;
let host;
const sessionToken = 'fixture-owner';
const base = '/ai/';
const book = { id: 'book', title: 'ブログ', updatedAt: '2026-12-19T08:00:00Z' };
const talk = { id: 'talk', title: '別の会話', updatedAt: '2026-12-19T08:00:00Z' };
const now = '2026-12-19T08:01:00Z';
const PERSON_TEXT = '@Muse これをブログにしてください';
const messages = (author, text, extra = {}) => [{ id: author + '-1', author, text, createdAt: now, ...extra }];
const settle = async () => { for (let n = 0; n < 3; n++) await vi.advanceTimersByTimeAsync(0); };
const button = (text) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
const click = (text) => button(text).click();
const submit = (form) => host.querySelector(form).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
const enter = (id, value) => {
  const field = host.querySelector('#' + id);
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
};

function mockApi({ rooms = [book], read, send, create, remove } = {}) {
  postJson.mockImplementation(async (body) => {
    switch (body.action) {
      case 'group_list': return { ok: true, groups: rooms };
      case 'group_read': {
        const group = rooms.find((g) => g.id === body.groupId);
        if (!group) throw Error('unknown_group');
        return { ok: true, group, messages: [], ...await read?.(body, group) };
      }
      case 'group_create': return { ok: true, group: await create(body) };
      case 'group_send': return { ok: true, message: await send(body) };
      case 'group_delete': return { ok: true, deleted: await remove(body) };
      default: throw Error('unexpected API action: ' + body.action);
    }
  });
}

async function mount(path, capability = true) {
  window.history.replaceState(null, '', path);
  listRequests.mockResolvedValue({ ok: true, requests: [], capabilities: { groupChat: capability } });
  vm = createApp(App);
  vm.mount(host);
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  window.scrollTo = vi.fn();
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
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('group chat v1', () => {
  it.each([false, 'true', null])('does not use group transport without an authenticated true capability: %j', async (cap) => {
    mockApi();
    await mount('/ai/groups/book', cap);
    expect(button('グループ')).toBeUndefined();
    expect(host.textContent).toContain('利用できません');
    expect(postJson).not.toHaveBeenCalled();
  });

  it('keeps group links separate from old chat URLs and validates Drive attachment links', () => {
    expect(buildRouteUrl({ base, view: 'groups', groupId: 'group-1' })).toBe('/ai/groups/group-1');
    expect(parseRoutePath('/ai/groups/group-1', base)).toMatchObject({ view: 'groups', groupId: 'group-1', threadId: null });
    expect(parseRoutePath('/ai/groups/group-1/muse', base).view).toBeNull();
    expect(parseRoutePath('/ai/old-thread/duet', base).threadId).toBe('old-thread');
    expect(driveAttachmentHref('https://drive.google.com/file/d/fixture/view')).toContain('/fixture/');
    expect(driveAttachmentHref('https://lh3.googleusercontent.com/d/fixture')).toContain('/fixture');
    expect(driveAttachmentHref('https://lh3.googleusercontent.com.evil.test/d/fixture')).toBeNull();
    expect(driveAttachmentHref('javascript:alert(1)')).toBeNull();
    expect(driveAttachmentHref('https://drive.google.com.evil.test/file')).toBeNull();
  });

  it('creates a group through the standalone screen and preserves the three fixed recipients', async () => {
    const rooms = [book];
    mockApi({ rooms, create: (body) => {
      const group = { id: body.clientGroupId, title: body.title, updatedAt: now };
      rooms.push(group);
      return group;
    } });
    await mount('/ai/');
    click('グループ');
    await settle();
    expect(window.location.pathname).toBe('/ai/groups');
    expect([...host.querySelectorAll('.group-members li')].map((n) => n.textContent)).toEqual(['藤原さん','Muse','Instinct','Duet']);
    enter('group-title', '新規グループ');
    submit('.group-create');
    await settle();
    expect(postJson).toHaveBeenCalledWith(expect.objectContaining({
      action: 'group_create', title: '新規グループ', sessionToken, clientGroupId: expect.any(String),
    }), { retries: 0 });
    expect(window.location.pathname).toMatch(/^\/ai\/groups\/[a-f0-9]+$/);
    expect(host.querySelector('.group-thread h2').textContent).toBe('新規グループ');
  });

  it('sends existing Drive file IDs and renders awaiting, receipt, unclassified reply and final separately', async () => {
    let outgoing;
    let reads = 0;
    mockApi({
      send: (body) => {
        outgoing = messages('user', body.text, {
          clientMessageId: body.clientMessageId,
          attachments: [{ fileId: 'drive-123', name: 'sample.png', url: 'https://lh3.googleusercontent.com/d/drive-123' }],
          deliveries: [{ recipient: 'muse', state: 'sent' }],
        })[0];
        return outgoing;
      },
      read: () => {
        if (!outgoing) return {};
        reads += 1;
        const state = ['sent', 'receipt', 'reply', 'final'][Math.min(reads - 1, 3)];
        const received = { ...outgoing, deliveries: [{ recipient: 'muse', state }] };
        const reply = state === 'final' ? messages('muse', '回答本文') : [];
        return { messages: [received, ...reply] };
      },
    });
    uploadImage.mockResolvedValue({ ok: true, attachment: { fileId: 'drive-123', name: 'sample.png' } });
    await mount('/ai/groups/book');
    const fileInput = host.querySelector('#group-attachments');
    Object.defineProperty(fileInput, 'files', { value: [new File(['x'], 'sample.png', { type: 'image/png' })] });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    click('@Muse');
    await settle();
    expect(host.querySelector('#group-message').value).toBe('@Muse ');
    enter('group-message', PERSON_TEXT);
    submit('.group-composer');
    await settle();
    expect(postJson).toHaveBeenCalledWith({
      action: 'group_send', sessionToken, groupId: book.id,
      clientMessageId: expect.any(String), text: PERSON_TEXT, attachments: [{ fileId: 'drive-123' }],
    }, { retries: 0 });
    expect(host.textContent).toContain('Muse：返信待ち');
    expect(host.querySelector('.group-message a')?.rel).toBe('noopener noreferrer');
    expect(host.querySelector('.group-message a')?.href).toBe('https://lh3.googleusercontent.com/d/drive-123');
    await vi.advanceTimersByTimeAsync(15000);
    expect(host.textContent).toContain('Muse：受付済み');
    await vi.advanceTimersByTimeAsync(15000);
    expect(host.textContent).toContain('Muse：返信あり・完了未確認');
    await vi.advanceTimersByTimeAsync(15000);
    expect(host.textContent).toContain('Muse：回答済み');
    expect(host.textContent).toContain('回答本文');
    expect(host.querySelectorAll('.group-message')).toHaveLength(2);
  });

  it('does not resend an unknown transport outcome except with the same ID after a deliberate check', async () => {
    const calls = [];
    mockApi({
      send: (body) => { calls.push(body.clientMessageId); throw new TypeError('lost result'); },
    });
    await mount('/ai/groups/book');
    enter('group-message', '@all 確認してください');
    submit('.group-composer');
    await settle();
    expect(host.textContent).toContain('送信結果が未確認');
    expect(host.querySelectorAll('.group-message')).toHaveLength(0);
    expect(host.querySelector('#group-message').value).toBe('@all 確認してください');
    await vi.advanceTimersByTimeAsync(45000);
    expect(calls).toHaveLength(1);
    click('送信状況を確認');
    await settle();
    expect(calls).toEqual([calls[0], calls[0]]);
  });

  it('clears an uncertain draft on confirmed read and does not leak drafts between rooms', async () => {
    let accepted;
    mockApi({
      rooms: [book, talk],
      send: (body) => { accepted = body; throw new TypeError('lost result'); },
      read: ({ groupId }) => groupId === book.id && accepted
        ? { messages: messages('user', accepted.text, { clientMessageId: accepted.clientMessageId }) }
        : {},
    });
    await mount('/ai/groups/book');
    enter('group-message', '下書きA');
    click('別の会話');
    await settle();
    expect(host.querySelector('#group-message').value).toBe('');
    click('ブログ');
    await settle();
    expect(host.querySelector('#group-message').value).toBe('下書きA');
    submit('.group-composer');
    await settle();
    expect(host.querySelector('#group-message').value).toBe('');
    expect(host.textContent).not.toContain('送信結果が未確認');
    expect(host.querySelectorAll('.group-message')).toHaveLength(1);
  });

  it('persists the same create ID across a lost acknowledgment and a refresh', async () => {
    const rooms = [];
    const ids = [];
    mockApi({ rooms, create: (body) => {
      ids.push(body.clientGroupId);
      if (ids.length === 1) throw new TypeError('lost result');
      const group = { id: body.clientGroupId, title: body.title, updatedAt: now };
      rooms.push(group);
      return group;
    } });
    await mount('/ai/groups');
    enter('group-title', '同じ作成');
    submit('.group-create');
    await settle();
    vm.unmount();
    vm = null;
    await mount('/ai/groups');
    expect(host.querySelector('#group-title').value).toBe('同じ作成');
    click('同じ作成を確認');
    await settle();
    expect(ids).toEqual([ids[0], ids[0]]);
    expect(host.querySelector('.group-thread h2')?.textContent).toBe('同じ作成');
  });

  it('retains editable input for a definitive rejection before any write', async () => {
    mockApi({ send: () => { throw new Error('invalid attachments'); } });
    await mount('/ai/groups/book');
    enter('group-message', '    @all コードとして扱う');
    submit('.group-composer');
    await settle();
    expect(postJson).toHaveBeenCalledWith(expect.objectContaining({ action: 'group_send', text: '    @all コードとして扱う' }), { retries: 0 });
    expect(host.querySelector('#group-message').value).toBe('    @all コードとして扱う');
    expect(host.querySelector('#group-message').disabled).toBe(false);
    expect(button('送信状況を確認')).toBeUndefined();
    expect(host.textContent).toContain('送信できませんでした');
  });

  it('deletes a group after inline confirmation and clears the open selection', async () => {
    const rooms = [book, talk];
    mockApi({ rooms, remove: (body) => {
      const i = rooms.findIndex((g) => g.id === body.groupId);
      rooms.splice(i, 1);
      return body.groupId;
    } });
    await mount('/ai/groups/book');
    expect(host.querySelector('.group-thread h2').textContent).toBe('ブログ');
    host.querySelector('[aria-label="ブログ を削除"]').click();
    await settle();
    expect(host.textContent).toContain('このグループを削除しますか？');
    click('本当に削除');
    await settle();
    expect(postJson).toHaveBeenCalledWith(
      { action: 'group_delete', sessionToken, groupId: book.id }, { retries: 0 },
    );
    expect(window.location.pathname).toBe('/ai/groups');
    expect(button('ブログ')).toBeUndefined();
    expect(button('別の会話')).toBeTruthy();
  });

  it('keeps the group and shows an error when deletion fails', async () => {
    mockApi({ remove: () => { throw new Error('group not found'); } });
    await mount('/ai/groups');
    host.querySelector('[aria-label="ブログ を削除"]').click();
    await settle();
    click('本当に削除');
    await settle();
    expect(host.textContent).toContain('グループを削除できませんでした。');
    expect(button('ブログ')).toBeTruthy();
  });

  it('keeps successive Slack pages in order and deduplicates overlap', async () => {
    mockApi({ read: ({ cursor }) => cursor
      ? { messages: [...messages('muse', '両方に出る'), ...messages('duet', '後で届いた', { createdAt: '2026-12-19T08:02:00Z' })] }
      : { messages: messages('muse', '両方に出る'), nextCursor: 'later' } });
    await mount('/ai/groups/book');
    expect(host.querySelectorAll('.group-message')).toHaveLength(2);
    expect(postJson).toHaveBeenCalledWith({ action: 'group_read', sessionToken, groupId: book.id, cursor: 'later' }, undefined);
  });
});
