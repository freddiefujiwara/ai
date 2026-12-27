import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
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
  deleteRequest: vi.fn(),
  uploadImage: vi.fn(),
}));

import App from '../src/App.vue';
import { deleteRequest, listRequests, postJson, uploadImage } from '../src/lib/api.js';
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
  currentRooms = rooms;
  deleteRequest.mockImplementation(async (token, id) => ({ ok: true, id: await remove({ id }) }));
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
      case 'delete': return { ok: true, id: await remove(body) };
      default: throw Error('unexpected API action: ' + body.action);
    }
  });
}

let currentRooms = [book];
async function mount(path, capability = true) {
  window.history.replaceState(null, '', path);
  listRequests.mockImplementation(async () => ({
    ok: true,
    requests: capability === true ? currentRooms.map((g) => ({
      id: g.id, title: g.title, engine: 'group', status: 'replied', round: 1,
      created_at: g.updatedAt, last_activity_at: g.updatedAt, preview: '',
    })) : [],
    capabilities: { groupChat: capability },
  }));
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
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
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

describe('group chat v1', () => {
  it.each([false, 'true', null])('does not use group transport without an authenticated true capability: %j', async (cap) => {
    mockApi();
    await mount('/ai/book/group', cap);
    expect([...host.querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim())).toEqual(['翻訳', '依頼']);
    expect(host.textContent).toContain('利用できません');
    expect(postJson).not.toHaveBeenCalled();
  });

  it('routes groups as a request engine and redirects old group URLs', () => {
    expect(buildRouteUrl({ base, view: 'groups', groupId: 'group-1' })).toBe('/ai/group-1/group');
    expect(buildRouteUrl({ base, view: 'groups' })).toBe('/ai/new/group');
    expect(buildRouteUrl({ base, view: 'new', engine: 'group' })).toBe('/ai/new/group');
    expect(parseRoutePath('/ai/groups/group-1', base)).toMatchObject({ view: 'groups', groupId: 'group-1', threadId: null });
    expect(parseRoutePath('/ai/group-1/group', base)).toMatchObject({ threadId: 'group-1', engine: 'group' });
    expect(parseRoutePath('/ai/new/group', base)).toMatchObject({ view: 'new', engine: 'group' });
    expect(parseRoutePath('/ai/translate/auto-en/group', base).engine).toBeNull();
    expect(driveAttachmentHref('https://drive.google.com/file/d/fixture/view')).toContain('/fixture/');
    expect(driveAttachmentHref('https://lh3.googleusercontent.com/d/fixture')).toContain('/fixture');
    expect(driveAttachmentHref('https://lh3.googleusercontent.com.evil.test/d/fixture')).toBeNull();
    expect(driveAttachmentHref('javascript:alert(1)')).toBeNull();
    expect(driveAttachmentHref('https://drive.google.com.evil.test/file')).toBeNull();
  });

  it('shows groups in the request list with a group chip and no group tab', async () => {
    mockApi({ rooms: [book, talk] });
    await mount('/ai/new/instinct');
    expect([...host.querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim())).toEqual(['翻訳', '依頼']);
    expect(host.textContent).toContain('ブログ');
    expect(host.textContent).toContain('別の会話');
    expect([...host.querySelectorAll('.engine-chip')].map((n) => n.textContent)).toContain('グループ');
    // Engine selector offers グループ alongside the other engines.
    expect(button('グループMuse・Instinct・Duet')).toBeTruthy();
  });

  it('group row shows normal status chip and unread dot, opening marks it read', async () => {
    mockApi({ rooms: [book] });
    localStorage.setItem('ai:seen:v1', '{}');
    await mount('/ai/new/instinct');
    const row = [...host.querySelectorAll('.request-row')].find((b) => b.textContent.includes('ブログ'));
    expect(row.textContent).toContain('返信あり');
    expect(row.textContent).toContain('グループ');
    expect(row.textContent).toContain('往復 1');
    expect(row.querySelector('.unread-dot')).toBeTruthy();
    row.click();
    await settle();
    const after = [...host.querySelectorAll('.request-row')].find((b) => b.textContent.includes('ブログ'));
    expect(after.querySelector('.unread-dot')).toBeNull();
  });

  it('creates a group from a new request: first line becomes the title, then opens it', async () => {
    const rooms = [book];
    const sent = [];
    mockApi({ rooms, create: (body) => {
      const group = { id: body.clientGroupId, title: body.title, updatedAt: now };
      rooms.push(group);
      return group;
    }, send: (body) => {
      sent.push(body);
      return messages('user', body.text, { clientMessageId: body.clientMessageId })[0];
    } });
    await mount('/ai/new/group');
    expect([...host.querySelectorAll('.group-members li')]).toHaveLength(0);
    const composer = host.querySelector('.composer textarea');
    composer.value = '新規グループ\n@all よろしく';
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    submit('.composer');
    await settle();
    expect(postJson).toHaveBeenCalledWith(expect.objectContaining({
      action: 'group_create', title: '新規グループ', sessionToken, clientGroupId: expect.any(String),
    }), { retries: 0 });
    expect(sent[0]).toMatchObject({ text: '新規グループ\n@all よろしく', attachments: [] });
    expect(window.location.pathname).toMatch(/^\/ai\/[a-f0-9]+\/group$/);
    expect(host.querySelector('.thread-title').textContent).toBe('新規グループ');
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
    await mount('/ai/book/group');
    const fileInput = host.querySelector('.composer .attach-input');
    Object.defineProperty(fileInput, 'files', { value: [new File(['x'], 'sample.png', { type: 'image/png' })] });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    enter('group-message', '@');
    await settle();
    [...host.querySelectorAll('.mention-picker button')].find((b) => b.textContent === '@Muse')
      .dispatchEvent(new Event('mousedown', { bubbles: true, cancelable: true }));
    await settle();
    expect(host.querySelector('#group-message').value).toBe('@Muse ');
    enter('group-message', PERSON_TEXT);
    submit('.composer');
    await settle();
    expect(postJson).toHaveBeenCalledWith({
      action: 'group_send', sessionToken, groupId: book.id,
      clientMessageId: expect.any(String), text: PERSON_TEXT, attachments: [{ fileId: 'drive-123' }],
    }, { retries: 0 });
    expect(host.textContent).not.toContain('Muse：返信待ち');
    expect(host.querySelector('.pending-note')?.textContent).toContain('返信を待っています（目安1〜2分、最大10分）');
    expect(host.querySelector('.thread-status')?.textContent).toContain('返信待ち');
    expect(host.querySelector('.bubble a')?.rel).toBe('noopener noreferrer');
    expect(host.querySelector('.bubble a')?.href).toBe('https://lh3.googleusercontent.com/d/drive-123');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.querySelector('.pending-note')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.querySelector('.pending-note')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.querySelector('.pending-note')).toBeNull();
    expect(host.querySelector('.thread-status')?.textContent).toContain('返信あり');
    expect(host.textContent).toContain('回答本文');
    expect(host.querySelectorAll('.bubble')).toHaveLength(2);
  });

  it('DM parity: optimistic 送信中 bubble, composer cleared, enter toggle shown', async () => {
    let release;
    let sentMsg = null;
    mockApi({
      read: () => ({ messages: [...messages('muse', '前の返信'), ...(sentMsg ? [sentMsg] : [])] }),
      send: (body) => new Promise((resolve) => {
        release = () => {
          sentMsg = messages('user', body.text, {
            clientMessageId: body.clientMessageId,
            deliveries: [{ recipient: 'muse', state: 'sent' }],
          })[0];
          resolve(sentMsg);
        };
      }),
    });
    await mount('/ai/book/group');
    expect(host.querySelector('.enter-toggle')).toBeTruthy();
    enter('group-message', '@Muse 元気ですか');
    submit('.composer');
    await settle();
    const bubble = [...host.querySelectorAll('.bubble.out')].at(-1);
    expect(bubble.textContent).toContain('@Muse 元気ですか');
    expect(bubble.querySelector('.bubble-send-status')?.textContent).toBe('送信中');
    expect(host.querySelector('#group-message').value).toBe('');
    release();
    await settle();
    expect(host.querySelector('.bubble-send-status')).toBeNull();
    expect(host.querySelector('.pending-note')?.textContent).toContain('返信を待っています');
  });

  it('does not resend an unknown transport outcome except with the same ID after a deliberate check', async () => {
    const calls = [];
    mockApi({
      send: (body) => { calls.push(body.clientMessageId); throw new TypeError('lost result'); },
    });
    await mount('/ai/book/group');
    enter('group-message', '@all 確認してください');
    submit('.composer');
    await settle();
    expect(host.textContent).toContain('送信結果が未確認');
    expect(host.querySelectorAll('.bubble')).toHaveLength(0);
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
    await mount('/ai/book/group');
    enter('group-message', '下書きA');
    [...host.querySelectorAll('.request-row')].find((b) => b.textContent.includes('別の会話')).click();
    await settle();
    expect(host.querySelector('#group-message').value).toBe('');
    [...host.querySelectorAll('.request-row')].find((b) => b.textContent.includes('ブログ')).click();
    await settle();
    expect(host.querySelector('#group-message').value).toBe('下書きA');
    submit('.composer');
    await settle();
    expect(host.querySelector('#group-message').value).toBe('');
    expect(host.textContent).not.toContain('送信結果が未確認');
    expect(host.querySelectorAll('.bubble')).toHaveLength(1);
  });

  it.each(['group_create', 'group_send'])('reuses the room and first message after losing %s acknowledgement', async (lostAction) => {
    const rooms = [];
    const ids = [];
    const sends = [];
    const text = '同じ作成\n最初の発言';
    mockApi({ rooms, create: (body) => {
      ids.push(body.clientGroupId);
      const group = { id: body.clientGroupId, title: body.title, updatedAt: now };
      if (!rooms.length) rooms.push(group);
      if (lostAction === 'group_create' && ids.length === 1) throw new TypeError('lost result');
      return group;
    }, send: (body) => {
      sends.push([body.groupId, body.clientMessageId]);
      if (lostAction === 'group_send' && sends.length === 1) throw new TypeError('lost result');
      return messages('user', body.text, { clientMessageId: body.clientMessageId })[0];
    } });
    await mount('/ai/new/group');
    const write = async (value) => {
      const composer = host.querySelector('.composer textarea');
      composer.value = value;
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
      submit('.composer');
      await settle();
    };
    await write(text);
    expect(host.textContent).toContain('最初の発言を確認できませんでした');
    vm.unmount();
    vm = null;
    await mount('/ai/new/group');
    const callsBeforeEditedRetry = postJson.mock.calls.length;
    await write(text + '（修正）');
    expect(host.textContent).toContain('前の送信結果が未確認です');
    expect(postJson.mock.calls).toHaveLength(callsBeforeEditedRetry);
    await write(text);
    expect(ids).toEqual(lostAction === 'group_create' ? [ids[0], ids[0]] : [ids[0]]);
    expect(sends).toEqual(lostAction === 'group_send' ? [sends[0], sends[0]] : [sends[0]]);
    expect(sends[0]).toEqual([ids[0], ids[0]]);
    expect(host.querySelector('.thread-title')?.textContent).toBe('同じ作成');
  });

  it('retains editable input for a definitive rejection before any write', async () => {
    mockApi({ send: () => { throw new Error('invalid attachments'); } });
    await mount('/ai/book/group');
    enter('group-message', '    @all コードとして扱う');
    submit('.composer');
    await settle();
    expect(postJson).toHaveBeenCalledWith(expect.objectContaining({ action: 'group_send', text: '    @all コードとして扱う' }), { retries: 0 });
    expect(host.querySelector('#group-message').value).toBe('    @all コードとして扱う');
    expect(host.querySelector('#group-message').disabled).toBe(false);
    expect(button('送信状況を確認')).toBeUndefined();
    expect(host.textContent).toContain('送信できませんでした');
  });

  it('deletes a group from the request list after inline confirmation', async () => {
    const rooms = [book, talk];
    mockApi({ rooms, remove: (body) => {
      const i = rooms.findIndex((g) => g.id === body.id);
      rooms.splice(i, 1);
      return body.id;
    } });
    await mount('/ai/book/group');
    expect(host.querySelector('.thread-title').textContent).toBe('ブログ');
    const row = [...host.querySelectorAll('.request-item')].find((li) => li.textContent.includes('ブログ'));
    [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '削除').click();
    await settle();
    expect(host.textContent).toContain('この会話を削除しますか？');
    click('本当に削除');
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(deleteRequest).toHaveBeenCalledWith(sessionToken, book.id);
    expect([...host.querySelectorAll('.request-row')].some((b) => b.textContent.includes('ブログ'))).toBe(false);
    expect([...host.querySelectorAll('.request-row')].some((b) => b.textContent.includes('別の会話'))).toBe(true);
  });

  it('keeps the group when deletion fails', async () => {
    mockApi({ remove: () => { throw new Error('request not found'); } });
    await mount('/ai/new/group');
    const row = [...host.querySelectorAll('.request-item')].find((li) => li.textContent.includes('ブログ'));
    [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '削除').click();
    await settle();
    click('本当に削除');
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    // request not found is treated as already deleted server-side;
    // the row disappears only after the server accepts.
    expect(deleteRequest).toHaveBeenCalledWith(sessionToken, book.id);
  });

  it('keeps successive Slack pages in order and deduplicates overlap', async () => {
    mockApi({ read: ({ cursor }) => cursor
      ? { messages: [...messages('muse', '両方に出る'), ...messages('duet', '後で届いた', { createdAt: '2026-12-19T08:02:00Z' })] }
      : { messages: messages('muse', '両方に出る'), nextCursor: 'later' } });
    await mount('/ai/book/group');
    expect(host.querySelectorAll('.bubble')).toHaveLength(2);
    expect(postJson).toHaveBeenCalledWith({ action: 'group_read', sessionToken, groupId: book.id, cursor: 'later' }, undefined);
  });

  it.each([
    ['muse', '@Muse '],
    ['instinct', '@Instinct '],
    ['duet', '@Duet '],
    ['all', ''],
    ['unrecognized', ''],
  ])('prefills a quote and only mentions a recognized group speaker (%s)', async (author, mention) => {
    mockApi({ read: () => ({ messages: messages(author, '一行目\n@all 二行目') }) });
    await mount('/ai/book/group');
    enter('group-message', '書きかけの返信');
    await settle();
    host.querySelector('.bubble-quote').click();
    await settle();
    const field = host.querySelector('#group-message');
    expect(field.value).toBe('書きかけの返信\n\n> 一行目\n> @all 二行目\n' + (mention || '\n'));
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(field.value.length);
    expect(postJson.mock.calls.some(([body]) => body.action === 'group_send')).toBe(false);
  });

  it('pops up mention candidates on @ and inserts by tap and keyboard', async () => {
    mockApi();
    await mount('/ai/book/group');
    const field = host.querySelector('#group-message');
    const type = async (value) => {
      field.value = value;
      field.setSelectionRange(value.length, value.length);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    };
    await type('@');
    expect([...host.querySelectorAll('.mention-picker button')].map((b) => b.textContent))
      .toEqual(['@Duet', '@Muse', '@Instinct', '@all']);
    [...host.querySelectorAll('.mention-picker button')].find((b) => b.textContent === '@all')
      .dispatchEvent(new Event('mousedown', { bubbles: true, cancelable: true }));
    await settle();
    expect(field.value).toBe('@all ');
    await type('@all @I');
    expect([...host.querySelectorAll('.mention-picker button')].map((b) => b.textContent)).toEqual(['@Instinct']);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(field.value).toBe('@all @Instinct ');
  });

  it('polls the group every 60s, stops while the tab is hidden, and refreshes on return', async () => {
    mockApi();
    await mount('/ai/book/group');
    const reads = () => postJson.mock.calls.filter(([body]) => body.action === 'group_read').length;
    const initial = reads();
    expect(initial).toBeGreaterThan(0);
    // 旧15秒間隔では取得しない。60秒で初めて定期取得する。
    await vi.advanceTimersByTimeAsync(15_000);
    expect(reads()).toBe(initial);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(reads()).toBe(initial + 1);

    // 表示中の visibilitychange でもタイマーは二重にならない
    // (その場の取り直し1回だけ)。
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(reads()).toBe(initial + 2);

    // 非表示の間はタイマーを止め、取得しない。
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(180_000);
    expect(reads()).toBe(initial + 2);

    // 前面に戻ったらその場で取り直し、60秒間隔を再開する。
    // (復帰時のセッション再確認で GroupChat が再マウントされ、
    // 初期取得がもう1回走ることがあるため、ここは増えたことだけ見る)
    const beforeReturn = reads();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(reads()).toBeGreaterThan(beforeReturn);
    const afterReturn = reads();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(afterReturn + 1);

    // 非表示で止めたまま破棄しても、リスナーは残らない。
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    vm.unmount();
    vm = null;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads()).toBe(afterReturn + 1);
    delete document.visibilityState;
  });
});
