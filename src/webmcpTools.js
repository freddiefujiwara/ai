// WebMCP のツール定義。ログイン中の既存セッションを使う。
// 読み取りは投稿・返信取り込み・既読化をせず、画面も変更しない。
// 送信・削除・名前変更は別ツールで、成功したら onChange で画面の一覧を更新する。
// どのツールも、呼ばれた時点と結果を返す直前の両方でログイン状態を確かめ、
// 途中でログアウト・期限切れ・別のログインへの切り替えがあれば結果を返さない。
// AI の返信は他者 (モデル) が書いた文章なので untrustedContentHint を付ける。
import * as defaultApi from './lib/api.js';
import * as defaultGroupApi from './lib/groupChat.js';
import { normalizeRequests, mergeMessages, displayTitle, engineLabel, statusLabel } from './lib/chat.js';
import { participantName, readGroupSnapshot } from './lib/groupChat.js';
import { unreadIds } from './lib/seen.js';
import { isTranslateRequest, parseTranslateRequest, translateSnippet } from './lib/translate.js';

const annotations = { readOnlyHint: true, untrustedContentHint: true };

function clip(text, max) {
  const value = typeof text === 'string' ? text : '';
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function clampLimit(value, fallback, max) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
}

async function groupConversation(read, token, id, cursor, max, alive = () => true) {
  const messages = [];
  const seen = new Set();
  let page;
  // Slack returns ascending pages. Bound the work of one call and return a
  // continuation cursor when more history is available.
  for (let n = 0; n < 4; n += 1) {
    if (!alive()) throw new Error(SESSION_CHANGED_CODE);
    seen.add(cursor);
    page = await read(token, id, cursor);
    if (page?.group?.id !== id || !Array.isArray(page.messages)) throw new Error('invalid group snapshot');
    messages.push(...page.messages);
    const next = typeof page.nextCursor === 'string' ? page.nextCursor : '';
    if (next && seen.has(next)) throw new Error('invalid group cursor');
    cursor = next;
    if (!cursor) break;
  }
  return {
    id,
    title: clip(page.group.title, 200),
    engine: engineLabel('group'),
    message_count: messages.length,
    ...(cursor ? { next_cursor: cursor } : {}),
    messages: messages.slice(-max).map((m) => {
      const out = {
        role: m.author === 'user' ? 'user' : 'assistant',
        author: participantName(m.author),
        at: m.createdAt || null,
        text: clip(m.text, 4000),
      };
      if (m.attachments?.length) out.attachments = m.attachments.slice(0, 10).map((a) => clip(a.name || 'file', 200));
      return out;
    }),
  };
}

// 実行中にログインが変わったことを示す内部のエラーコード。
const SESSION_CHANGED_CODE = 'webmcp: session changed';
const SESSION_CHANGED = { error: 'The sign-in on the page ended or changed while the tool was running, so nothing is returned. Sign in on the page again.' };
const SESSION_CHANGED_AFTER_WRITE = { error: 'The sign-in on the page ended or changed while the tool was running. The change may already have been made; sign in on the page again and check with list_conversations or get_conversation before retrying.' };

function failure(err, what) {
  const message = String((err && err.message) || '');
  if (message === SESSION_CHANGED_CODE) return SESSION_CHANGED;
  if (message === 'unauthorized') return { error: 'The session has expired. Sign in on the page again.' };
  return { error: `Could not load ${what}${message ? ` (${message})` : ''}.` };
}

function writeFailure(err, what) {
  const message = String((err && err.message) || '');
  if (message === SESSION_CHANGED_CODE) return SESSION_CHANGED;
  if (message === 'unauthorized') return { error: 'The session has expired. Sign in on the page again.' };
  return { error: `Could not ${what}${message ? ` (${message})` : ''}.` };
}

export const WEBMCP_TEXT_LIMIT = 18000;

// 入力のエンジン名 -> ai-gas の engine 値。'Muse' は Slack 経由が現行。
const ENGINE_INPUTS = {
  muse: 'muse-slack', 'muse-slack': 'muse-slack', instinct: 'instinct',
  groq: 'groq', duet: 'duet', group: 'group',
};

function freshId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const NOT_SIGNED_IN = { error: 'Not signed in. Sign in on the page (Google or a share link) first.' };
export const WEBMCP_TITLE_LIMIT = 200;

// expiresAt を過ぎたセッションはログインしていない扱いにする。
function isExpired(session, now) {
  if (!session || !session.expiresAt) return false;
  const exp = Date.parse(session.expiresAt);
  return !Number.isNaN(exp) && exp <= now;
}

// getSession: () => { token } | null (App.vue の session.value)
// getSeen: () => 端末の既読記録 (App.vue の seenMap.value)。未読の判定だけに使う。
export function createWebMcpTools({
  getSession, getSeen = () => ({}), api = defaultApi,
  groupApi = defaultGroupApi, onChange = null, readGroup = readGroupSnapshot,
  now = () => Date.now(),
} = {}) {
  const tokenOf = () => {
    const session = typeof getSession === 'function' ? getSession() : null;
    if (!session || typeof session.token !== 'string' || !session.token) return '';
    return isExpired(session, now()) ? '' : session.token;
  };
  // 呼ばれた時点と同じログインが続いているか。
  const stillSignedIn = (token) => Boolean(token) && tokenOf() === token;
  // 画面の更新は、同じログインが続いているときだけ行う (別アカウントの一覧を混ぜない)。
  const notify = (token, event) => {
    if (typeof onChange !== 'function' || !stillSignedIn(token)) return;
    try { onChange(event); } catch { /* 画面更新の失敗で結果を変えない */ }
  };
  const summary = (r, unread) => ({
    id: r.id,
    title: clip(displayTitle(r), 200),
    engine: engineLabel(r.engine),
    status: r.status,
    status_label: statusLabel(r.status),
    unread: unread.has(r.id),
    created_at: r.created_at || null,
    last_activity_at: r.last_activity_at || null,
  });

  const tools = [
    {
      name: 'list_conversations',
      description: 'List individual and group chat conversations, newest first: id, title, engine, status (pending = waiting for a reply) and whether a reply is unread on this device. Optional text filter on title and first message.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Only conversations whose title or first message contains this text (case-insensitive).' },
          unread_only: { type: 'boolean', default: false, description: 'Only conversations with an unread reply.' },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Maximum number of conversations to return.' },
        },
      },
      annotations,
      async execute(input = {}) {
        const token = tokenOf();
        if (!token) return NOT_SIGNED_IN;
        try {
          const data = await api.listRequests(token);
          const list = normalizeRequests(data && data.requests);
          const unread = new Set(unreadIds(list, getSeen() || {}));
          const q = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
          const matching = list.filter((r) => (!q || `${displayTitle(r)} ${r.preview || ''}`.toLowerCase().includes(q))
            && (input.unread_only !== true || unread.has(r.id)));
          return {
            total: matching.length,
            conversations: matching.slice(0, clampLimit(input.limit, 20, 100)).map((r) => summary(r, unread)),
          };
        } catch (err) {
          return failure(err, 'the conversations');
        }
      },
    },
    {
      name: 'search_conversations',
      description: 'Full-text search over individual chat messages (server side). For group titles use list_conversations with a query. Returns matching conversations with a snippet. Use get_conversation to read one.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to search for in message bodies.' },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Maximum number of conversations to return.' },
        },
        required: ['query'],
      },
      annotations,
      async execute(input = {}) {
        const token = tokenOf();
        if (!token) return NOT_SIGNED_IN;
        const q = typeof input.query === 'string' ? input.query.trim().slice(0, 200) : '';
        if (!q) return { error: 'query is required.' };
        try {
          const data = await api.searchRequests(token, q);
          const raw = Array.isArray(data && data.requests) ? data.requests : [];
          const snippets = new Map(raw.filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
          const list = normalizeRequests(raw);
          return {
            query: q,
            total: list.length,
            conversations: list.slice(0, clampLimit(input.limit, 20, 100)).map((r) => {
              const hit = snippets.get(r.id) || {};
              const out = {
                id: r.id,
                title: clip(displayTitle(r), 200),
                engine: engineLabel(r.engine),
                status: r.status,
                last_activity_at: r.last_activity_at || null,
              };
              if (typeof hit.snippet === 'string' && hit.snippet) out.snippet = clip(hit.snippet, 300);
              if (Number.isFinite(Number(hit.matches)) && hit.matches !== undefined) out.matches = Number(hit.matches);
              return out;
            }),
          };
        } catch (err) {
          return failure(err, 'the search results');
        }
      },
    },
    {
      name: 'get_conversation',
      description: 'Read an individual or group conversation by id. Returns messages in order (role "user" or "assistant"); group messages also identify the speaker. Does not mark anything as read or collect new replies.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Conversation id from list_conversations or search_conversations.' },
          max_messages: { type: 'integer', minimum: 1, maximum: 100, default: 30, description: 'Return up to this many of the latest messages in the history read.' },
          cursor: { type: 'string', description: 'For groups only: continue with next_cursor from a previous call.' },
        },
        required: ['id'],
      },
      annotations,
      async execute(input = {}) {
        const token = tokenOf();
        if (!token) return NOT_SIGNED_IN;
        const id = typeof input.id === 'string' ? input.id.trim() : '';
        if (!id) return { error: 'id is required.' };
        try {
          // collect: false = 保存済みの内容だけを読む速い読み出し (Slack の返信取り込みを起こさない)。
          const max = clampLimit(input.max_messages, 30, 100);
          const cursor = typeof input.cursor === 'string' ? input.cursor.trim() : '';
          const alive = () => stillSignedIn(token);
          if (cursor) return await groupConversation(readGroup, token, id, cursor, max, alive);
          let data;
          try {
            data = await api.result(token, id, { collect: false });
          } catch (err) {
            if (err?.message !== 'request not found' || !/^[A-Za-z0-9_-]{12,80}$/.test(id)) throw err;
            try {
              return await groupConversation(readGroup, token, id, '', max, alive);
            } catch (groupError) {
              // Preserve the old not-found result on older backends or for a missing group.
              if (!['unknown action', 'group not found', 'group chat is not configured'].includes(groupError?.message)) throw groupError;
              throw err;
            }
          }
          const messages = mergeMessages([], data && data.messages);
          return {
            id,
            title: clip(data && typeof data.title === 'string' ? data.title : '', 200),
            engine: engineLabel(data && data.engine),
            status: data && typeof data.status === 'string' ? data.status : '',
            message_count: messages.length,
            messages: messages.slice(-max).map((m) => {
              const out = {
                role: m.direction === 'in' ? 'assistant' : 'user',
                round: m.round,
                at: m.at || null,
                text: clip(m.text, 4000),
              };
              if (m.attachments) out.attachments = m.attachments.slice(0, 10).map((a) => clip(a.name || 'file', 200));
              return out;
            }),
          };
        } catch (err) {
          return failure(err, 'the conversation');
        }
      },
    },
    {
      name: 'list_translations',
      description: 'List recent translation requests from the translate panel, newest first: id, source/target language codes (ja, en, zh; auto = detected), status and the start of the original text. Use get_conversation with the id to read the translation.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: 'Maximum number of translations to return.' },
        },
      },
      annotations,
      async execute(input = {}) {
        const token = tokenOf();
        if (!token) return NOT_SIGNED_IN;
        try {
          const data = await api.listRequests(token, { kind: 'translate' });
          const items = normalizeRequests(data && data.requests).filter((r) => isTranslateRequest(r.preview));
          return {
            translations: items.slice(0, clampLimit(input.limit, 10, 50)).map((r) => {
              const parsed = parseTranslateRequest(r.preview) || {};
              return {
                id: r.id,
                source: parsed.source || null,
                target: parsed.target || null,
                status: r.status,
                created_at: r.created_at || null,
                original: translateSnippet(parsed.original || '', 200),
              };
            }),
          };
        } catch (err) {
          return failure(err, 'the translations');
        }
      },
    },
    {
      name: 'post_message',
      description: 'Send a message. Without conversation_id it starts a new conversation with the chosen engine (default instinct; Muse = Muse via Slack, group = group chat where @Muse/@Instinct/@Duet/@all mentions pick who replies). With conversation_id it posts a follow-up in that conversation (engine is taken from the conversation). Returns the conversation id and status; the reply arrives asynchronously, read it later with get_conversation.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: `Message text, 1-${WEBMCP_TEXT_LIMIT} characters.` },
          engine: { type: 'string', enum: ['Muse', 'instinct', 'groq', 'duet', 'group'], default: 'instinct', description: 'Engine for a new conversation. Ignored for follow-ups.' },
          conversation_id: { type: 'string', description: 'Existing conversation id to post a follow-up into.' },
        },
        required: ['text'],
      },
      annotations: { readOnlyHint: false, untrustedContentHint: true },
      async execute(input = {}) {
        const token = tokenOf();
        if (!token) return NOT_SIGNED_IN;
        const text = typeof input.text === 'string' ? input.text.trim() : '';
        if (!text) return { error: 'text is required.' };
        if (text.length > WEBMCP_TEXT_LIMIT) return { error: `text is too long (max ${WEBMCP_TEXT_LIMIT} characters).` };
        const conversationId = typeof input.conversation_id === 'string' ? input.conversation_id.trim() : '';
        try {
          let out;
          if (conversationId) {
            // 続きは会話のエンジンに従う (グループ・Duet の送り先を間違えない)。
            let engine = '';
            try {
              const data = await api.listRequests(token);
              const found = normalizeRequests(data && data.requests).find((r) => r.id === conversationId);
              if (found) engine = found.engine;
            } catch { /* 一覧が読めなくても通常の続き送信を試す */ }
            // 一覧を待つあいだにログインが変わったら送らない。
            if (!stillSignedIn(token)) return SESSION_CHANGED;
            if (engine === 'group') {
              await groupApi.sendGroup(token, conversationId, { clientMessageId: freshId(), text, attachments: [] });
              out = { id: conversationId, engine: 'group', status: 'pending' };
            } else {
              const data = await api.answer(token, conversationId, text, engine === 'duet' ? { engine: 'duet' } : {});
              out = { id: (data && data.id) || conversationId, engine: engine || null, status: (data && data.status) || 'pending' };
            }
          } else {
            const engine = ENGINE_INPUTS[typeof input.engine === 'string' ? input.engine.trim().toLowerCase() : ''] || 'instinct';
            if (engine === 'group') {
              const title = text.split('\n')[0].trim().slice(0, 100) || 'グループ';
              const created = await groupApi.createGroup(token, title, freshId());
              const groupId = created && created.group && created.group.id;
              if (!groupId) return { error: 'Could not create the group conversation.' };
              // 作成を待つあいだにログインが変わったら最初の発言は送らない。
              if (!stillSignedIn(token)) return SESSION_CHANGED_AFTER_WRITE;
              await groupApi.sendGroup(token, groupId, { clientMessageId: freshId(), text, attachments: [] });
              out = { id: groupId, engine: 'group', status: 'pending' };
            } else {
              const data = await api.ask(token, text, engine);
              out = { id: (data && data.id) || null, engine, status: (data && data.status) || 'pending' };
            }
          }
          notify(token, { type: 'post', id: out.id });
          return out;
        } catch (err) {
          return writeFailure(err, 'send the message');
        }
      },
    },
    {
      name: 'delete_conversation',
      description: 'Delete one conversation (thread) by id, including group conversations. This is permanent and cannot be undone. Deletes exactly the one conversation named; there is no bulk delete.',
      inputSchema: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string', description: 'Conversation id from list_conversations or search_conversations.' },
        },
        required: ['conversation_id'],
      },
      annotations: { readOnlyHint: false, destructiveHint: true, untrustedContentHint: true },
      async execute(input = {}) {
        const token = tokenOf();
        if (!token) return NOT_SIGNED_IN;
        const id = typeof input.conversation_id === 'string' ? input.conversation_id.trim() : '';
        if (!id) return { error: 'conversation_id is required.' };
        try {
          await api.deleteRequest(token, id);
          notify(token, { type: 'delete', id });
          return { ok: true, id, deleted: true };
        } catch (err) {
          return writeFailure(err, 'delete the conversation');
        }
      },
    },
    {
      name: 'rename_conversation',
      description: `Rename one individual conversation by id (the same as "名前を変更" on the page). An empty title clears the custom name. Group conversations cannot be renamed. Title up to ${WEBMCP_TITLE_LIMIT} characters.`,
      inputSchema: {
        type: 'object',
        properties: {
          conversation_id: { type: 'string', description: 'Conversation id from list_conversations or search_conversations.' },
          title: { type: 'string', description: `New title, up to ${WEBMCP_TITLE_LIMIT} characters. An empty string clears the custom name.` },
        },
        required: ['conversation_id', 'title'],
      },
      annotations: { readOnlyHint: false, untrustedContentHint: true },
      async execute(input = {}) {
        const token = tokenOf();
        if (!token) return NOT_SIGNED_IN;
        const id = typeof input.conversation_id === 'string' ? input.conversation_id.trim() : '';
        if (!id) return { error: 'conversation_id is required.' };
        if (typeof input.title !== 'string') return { error: 'title is required (use an empty string to clear the name).' };
        const title = input.title.replace(/\s+/g, ' ').trim();
        if (title.length > WEBMCP_TITLE_LIMIT) return { error: `title is too long (max ${WEBMCP_TITLE_LIMIT} characters).` };
        try {
          // 画面と同じく、グループの会話には名前を付けない。
          try {
            const data = await api.listRequests(token);
            const found = normalizeRequests(data && data.requests).find((r) => r.id === id);
            if (found && found.engine === 'group') return { error: 'Group conversations cannot be renamed.' };
          } catch { /* 一覧が読めなくても名前変更を試す */ }
          if (!stillSignedIn(token)) return SESSION_CHANGED;
          const data = await api.rename(token, id, title);
          const saved = data && typeof data.title === 'string' ? data.title : title;
          notify(token, { type: 'rename', id, title: saved });
          return { ok: true, id, title: clip(saved, WEBMCP_TITLE_LIMIT) };
        } catch (err) {
          return writeFailure(err, 'rename the conversation');
        }
      },
    },
  ];

  // 結果を返す直前にもう一度ログインを確かめる。途中でログアウト・期限切れ・
  // 別のログインへの切り替えがあれば、読み取りの結果は返さず、書き込みは
  // 「反映済みかもしれない」と伝える。
  return tools.map((tool) => ({
    ...tool,
    async execute(input) {
      const token = tokenOf();
      const out = await tool.execute(input);
      if (!token || stillSignedIn(token)) return out;
      if (out === SESSION_CHANGED || out === SESSION_CHANGED_AFTER_WRITE) return out;
      return tool.annotations && tool.annotations.readOnlyHint === false ? SESSION_CHANGED_AFTER_WRITE : SESSION_CHANGED;
    },
  }));
}
