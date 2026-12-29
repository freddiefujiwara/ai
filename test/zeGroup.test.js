// Task 05: browser reading from the ze group store. Dummy data only.
import { describe, expect, it, vi } from 'vitest';
import { createZeReader, createZeSubscription, zeRowToMessage } from '../src/lib/zeGroup.js';

vi.mock('../src/lib/api.js', async (actual) => ({
  ...await actual(),
  postJson: vi.fn(),
  uploadImage: vi.fn(),
  uploadVideo: vi.fn(),
}));

import { createApp } from 'vue';
import GroupChat from '../src/components/GroupChat.vue';
import { postJson } from '../src/lib/api.js';

const ROOM = 'a'.repeat(32);
const row = (over = {}) => ({
  seq: 2, room_id: ROOM, channel_id: 'CGROUP', slack_ts: '1798495731.000002',
  thread_ts: '1798495730.000001', client_message_id: 'gas:' + ROOM + ':' + 'b'.repeat(32),
  author: 'user', body: '@Muse hi', attachments: [],
  created_at: '2026-12-29T00:00:00.000Z', edited_at: null, deleted_at: null,
  marker: 'msg:x', delivery: 'sent', ...over,
});

describe('ze row mapping', () => {
  it('maps a GAS-posted user row with client id and delivery', () => {
    expect(zeRowToMessage(row())).toMatchObject({
      id: '1798495731.000002', clientMessageId: 'b'.repeat(32), author: 'user',
      text: '@Muse hi', deliveries: [{ recipient: 'group', state: 'sent' }],
    });
  });

  it('skips the thread root and tombstones', () => {
    expect(zeRowToMessage(row({ thread_ts: null }))).toBeNull();
    expect(zeRowToMessage(row({ deleted_at: '2026-12-29T01:00:00.000Z', body: '' }))).toBeNull();
  });

  it('recovers author/state from a collected relay prefix and marker', () => {
    const relay = zeRowToMessage(row({
      author: 'user', client_message_id: 'slack:CGROUP:1798495732.000003',
      body: '【Muse】（本回答）done &lt;ok&gt;\n\n[/ai-group:reply:x]',
      delivery: 'pending',
    }));
    expect(relay).toMatchObject({ author: 'muse', text: 'done <ok>', replyState: 'final' });
    expect(relay.clientMessageId).toBeUndefined();
    const receipt = zeRowToMessage(row({ body: '【Duet・受付】working\n\n[/ai-group:reply:y]' }));
    expect(receipt).toMatchObject({ author: 'duet', text: 'working', replyState: 'receipt' });
  });

  it('keeps a GAS-posted agent row clean', () => {
    expect(zeRowToMessage(row({
      author: 'instinct', body: 'answer', delivery: 'final',
      client_message_id: 'gas:relay-1',
    }))).toMatchObject({ author: 'instinct', text: 'answer', replyState: 'final' });
  });
});

describe('ze reader', () => {
  it('pages after_seq with a bearer token and sorts by time', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, init) => {
      calls.push({ url, init });
      const after = Number(new URL(url).searchParams.get('after_seq'));
      const body = after === 0
        ? { ok: true, messages: [row({ seq: 3, slack_ts: '1798495732.000003', created_at: '2026-12-29T00:02:00.000Z', body: 'second' })], next_seq: 3, has_more: true, head_seq: 4 }
        : { ok: true, messages: [row()], next_seq: 4, has_more: false, head_seq: 4 };
      return { ok: true, status: 200, json: async () => body };
    });
    const reader = createZeReader({
      baseUrl: 'https://ze.example.test/ze-group/', token: 'dummy-token', roomId: ROOM, fetchImpl,
    });
    const data = await reader.readAll();
    expect(data.headSeq).toBe(4);
    expect(data.messages.map((m) => m.text)).toEqual(['@Muse hi', 'second']);
    expect(calls[0].url).toBe('https://ze.example.test/ze-group/rooms/' + ROOM + '/messages?after_seq=0&limit=200');
    expect(calls[0].init.headers.Authorization).toBe('Bearer dummy-token');
    expect(calls[0].url).not.toContain('dummy-token');
  });

  it('rejects HTTP and shape failures so the caller can fall back', async () => {
    const http = createZeReader({
      baseUrl: 'https://ze.example.test', token: 't', roomId: ROOM,
      fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    });
    await expect(http.readAll()).rejects.toThrow('ze_read_failed');
    const shape = createZeReader({
      baseUrl: 'https://ze.example.test', token: 't', roomId: ROOM,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, messages: 'no' }) }),
    });
    await expect(shape.readAll()).rejects.toThrow('ze_read_failed');
  });
});

describe('ze subscription', () => {
  it('parses SSE head notices from a fetch stream and stops cleanly', async () => {
    const heads = [];
    const encoder = new TextEncoder();
    let controller;
    const stream = new ReadableStream({ start(c) { controller = c; } });
    const fetchImpl = vi.fn(async (url, init) => {
      expect(url).toBe('https://ze.example.test/rooms/' + ROOM + '/events');
      expect(init.headers.Authorization).toBe('Bearer dummy-token');
      return { ok: true, status: 200, body: stream };
    });
    const sub = createZeSubscription({
      getConfig: async () => ({ baseUrl: 'https://ze.example.test', token: 'dummy-token', roomId: ROOM }),
      onHead: (seq) => heads.push(seq),
      fetchImpl,
      sleep: async () => {},
    });
    sub.start();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    controller.enqueue(encoder.encode('retry: 3000\nid: 4\nevent: head\ndata: {"seq":4}\n\n: hb\n\n'));
    controller.enqueue(encoder.encode('id: 5\nevent: head\ndata: {"seq":5}\n\n'));
    await vi.waitFor(() => expect(heads).toEqual([4, 5]));
    sub.stop();
    controller.close();
  });

  it('does not connect when config is unavailable', async () => {
    const fetchImpl = vi.fn();
    const sub = createZeSubscription({
      getConfig: async () => null, onHead: () => {}, fetchImpl, sleep: async () => {},
    });
    sub.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchImpl).not.toHaveBeenCalled();
    sub.stop();
  });
});

describe('GroupChat ze read integration', () => {
  const mount = async () => {
    postJson.mockClear();
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    const vm = createApp(GroupChat, { sessionToken: 'fixture-owner', groupId: ROOM });
    vm.mount(host);
    return { host, vm };
  };
  const zeConfig = {
    ok: true,
    ze: {
      enabled: true, baseUrl: 'https://ze.example.test/ze-group', roomId: ROOM,
      token: 'dummy-token', expiresAt: new Date(Date.now() + 600_000).toISOString(),
    },
    group: { id: ROOM, title: 'ze room', updatedAt: '2026-12-29T00:00:00.000Z' },
  };

  it('reads from ze without calling GAS group_read', async () => {
    postJson.mockImplementation(async (body) => {
      if (body.action === 'group_ze_config') return zeConfig;
      throw new Error('unexpected GAS action: ' + body.action);
    });
    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith('/events')) {
        return { ok: true, status: 200, body: new ReadableStream({ start() {} }) };
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true, head_seq: 2, next_seq: 2, has_more: false,
          messages: [row(), row({
            seq: 3, slack_ts: '1798495732.000003', author: 'muse', body: 'ze answer',
            delivery: 'final', client_message_id: 'gas:relay-1',
            created_at: '2026-12-29T00:01:00.000Z',
          })],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchImpl);
    const { host, vm } = await mount();
    await vi.waitFor(() => expect(host.textContent).toContain('ze answer'));
    expect(host.textContent).toContain('ze room');
    expect(postJson.mock.calls.map(([body]) => body.action)).toEqual(['group_ze_config']);
    vm.unmount();
    vi.unstubAllGlobals();
  });

  it('falls back to GAS group_read when ze is unreachable', async () => {
    postJson.mockImplementation(async (body) => {
      if (body.action === 'group_ze_config') return zeConfig;
      if (body.action === 'group_read') {
        return {
          ok: true,
          group: { id: ROOM, title: 'gas room', updatedAt: '2026-12-29T00:00:00.000Z' },
          messages: [{
            id: 'm1', author: 'muse', text: 'gas answer',
            createdAt: '2026-12-29T00:01:00.000Z', attachments: [],
          }],
        };
      }
      throw new Error('unexpected GAS action: ' + body.action);
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    const { host, vm } = await mount();
    await vi.waitFor(() => expect(host.textContent).toContain('gas answer'));
    expect(postJson.mock.calls.map(([body]) => body.action))
      .toEqual(['group_ze_config', 'group_read']);
    vm.unmount();
    vi.unstubAllGlobals();
  });
});
