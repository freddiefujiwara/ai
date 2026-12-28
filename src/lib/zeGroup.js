// Browser side of the ze group store (task 05). When GAS reports the
// room as ze-enabled (group_ze_config), /ai reads group bodies from
// ze directly: after_seq paging plus SSE head notices over a fetch
// stream (EventSource cannot set the Authorization header). The
// viewer token is short-lived, per room, kept in memory only and
// never put in a URL. Any failure falls back to the GAS group_read
// path in GroupChat.vue, so ze being down or the flag being off
// changes nothing for the reader.

const AUTHORS = { Muse: 'muse', Instinct: 'instinct', Duet: 'duet' };
const MARKER_LINE = /^\[\/ai-group:[^\]]+\]$/;

function decodeSlackText(text) {
  return text.replace(/&(amp|lt|gt);/g, (_, code) => ({ amp: '&', lt: '<', gt: '>' }[code]));
}

// One ze ledger row -> the message shape GroupChat renders, or null
// for rows the old GAS read never showed (thread root, tombstones).
export function zeRowToMessage(row) {
  if (!row || !row.thread_ts || row.deleted_at) return null;
  let text = String(row.body || '');
  const lines = text.split('\n');
  const hadMarker = MARKER_LINE.test(lines[lines.length - 1] || '');
  if (hadMarker) {
    // Collected from Slack: marker line plus entity-encoded text.
    text = decodeSlackText(lines.slice(0, -1).join('\n').replace(/\n$/, ''));
  }
  let author = ['user', 'muse', 'instinct', 'duet'].includes(row.author) ? row.author : 'user';
  let replyState = null;
  // Agent relays post under the owner's Slack account, so a collected
  // row can arrive as author "user" with a 【Name】 prefix. The GAS
  // relay row (author already set, clean body) wins when present.
  const prefix = /^【(Muse|Instinct|Duet)(・受付)?】/.exec(text);
  if (prefix && author === 'user') {
    author = AUTHORS[prefix[1]];
    text = text.slice(prefix[0].length).trim();
    if (prefix[2] || text.startsWith('（受付）')) replyState = 'receipt';
    else if (text.startsWith('（本回答）')) replyState = 'final';
    else replyState = 'reply';
    text = text.replace(/^（(?:受付|本回答)）/, '').trim();
  } else if (author !== 'user') {
    replyState = ['receipt', 'reply', 'final'].includes(row.delivery) ? row.delivery : 'reply';
  }
  if (!text && !(row.attachments || []).length) return null;
  const client = /^gas:[a-f0-9]{32}:([A-Za-z0-9_-]{12,80})$/.exec(row.client_message_id || '');
  return {
    id: row.slack_ts,
    ...(client && author === 'user' ? { clientMessageId: client[1] } : {}),
    author,
    text,
    createdAt: row.created_at,
    attachments: (row.attachments || []).map((a) => ({
      fileId: a.id, name: a.name || '', url: '',
    })),
    ...(author === 'user' && row.delivery
      ? { deliveries: [{ recipient: 'group', state: row.delivery }] }
      : {}),
    ...(replyState ? { replyState } : {}),
  };
}

export function createZeReader({ baseUrl, token, roomId, fetchImpl = fetch }) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const headers = { Authorization: 'Bearer ' + token };
  async function page(afterSeq, limit = 200) {
    const res = await fetchImpl(
      `${base}/rooms/${roomId}/messages?after_seq=${afterSeq}&limit=${limit}`,
      { headers });
    if (!res.ok) throw new Error('ze_read_failed');
    const data = await res.json();
    if (!data || data.ok !== true || !Array.isArray(data.messages)
      || !Number.isSafeInteger(data.next_seq) || !Number.isSafeInteger(data.head_seq)) {
      throw new Error('ze_read_failed');
    }
    return data;
  }
  // Whole room, oldest first. Rows are latest-state per message, so
  // paging after_seq from 0 is the full history; the cap only guards
  // against a misbehaving server looping forever.
  async function readAll() {
    const byTs = new Map();
    let afterSeq = 0;
    let headSeq = 0;
    for (let n = 0; n < 50; n++) {
      const data = await page(afterSeq);
      headSeq = data.head_seq;
      for (const row of data.messages) byTs.set(row.slack_ts, row);
      afterSeq = data.next_seq;
      if (!data.has_more) break;
      if (n === 49) throw new Error('ze_read_failed');
    }
    const messages = [...byTs.values()]
      .map(zeRowToMessage)
      .filter(Boolean)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return { messages, headSeq, nextSeq: afterSeq };
  }
  return { page, readAll };
}

// SSE head notices. getConfig() returns a fresh {baseUrl, token,
// roomId} (refreshing the viewer token when needed) or null to stop.
// Reconnects with a fixed delay while running; onHead(seq) fires for
// every head notice, including the one sent on connect.
export function createZeSubscription({
  getConfig, onHead, fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  retryMs = 3000,
}) {
  let running = false;
  let controller = null;
  async function run() {
    while (running) {
      try {
        const config = await getConfig();
        if (!config || !running) return;
        controller = new AbortController();
        const base = String(config.baseUrl || '').replace(/\/+$/, '');
        const res = await fetchImpl(`${base}/rooms/${config.roomId}/events`, {
          headers: { Authorization: 'Bearer ' + config.token },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) throw new Error('ze_events_failed');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let cut;
          while ((cut = buffer.indexOf('\n\n')) >= 0) {
            const event = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const data = /^data: (.+)$/m.exec(event);
            if (!data) continue;
            try {
              const parsed = JSON.parse(data[1]);
              if (Number.isSafeInteger(parsed.seq)) onHead(parsed.seq);
            } catch { /* heartbeat or partial line: ignore */ }
          }
        }
      } catch {
        if (!running) return;
      }
      if (running) await sleep(retryMs);
    }
  }
  return {
    start() {
      if (running) return;
      running = true;
      void run();
    },
    stop() {
      running = false;
      controller?.abort();
      controller = null;
    },
  };
}
