// WebMCP のツール定義 (読み取り専用)。ブラウザの AI エージェントが、
// 画面をクリックせずに会話の一覧・検索・中身・翻訳履歴を読めるようにする。
// 既存の ai-gas の読み取り API (list / search / result) とログイン中の
// セッションをそのまま使い、送信・削除・名前変更・既読化はしない。
// 画面の状態 (一覧・開いている会話) も変えない。
// AI の返信は他者 (モデル) が書いた文章なので untrustedContentHint を付ける。
import * as defaultApi from './lib/api.js';
import { normalizeRequests, mergeMessages, displayTitle, engineLabel, statusLabel } from './lib/chat.js';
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

function failure(err, what) {
  const message = String((err && err.message) || '');
  if (message === 'unauthorized') return { error: 'The session has expired. Sign in on the page again.' };
  return { error: `Could not load ${what}${message ? ` (${message})` : ''}.` };
}

const NOT_SIGNED_IN = { error: 'Not signed in. Sign in on the page (Google or a share link) first.' };

// getSession: () => { token } | null (App.vue の session.value)
// getSeen: () => 端末の既読記録 (App.vue の seenMap.value)。未読の判定だけに使う。
export function createWebMcpTools({ getSession, getSeen = () => ({}), api = defaultApi } = {}) {
  const tokenOf = () => {
    const session = typeof getSession === 'function' ? getSession() : null;
    return session && typeof session.token === 'string' && session.token ? session.token : '';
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

  return [
    {
      name: 'list_conversations',
      description: 'List the AI chat conversations (Muse, Groq, Instinct, Duet), newest first: id, title, engine, status (pending = waiting for a reply) and whether a reply is unread on this device. Optional text filter on title and first message.',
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
      description: 'Full-text search over the messages of all conversations (server side). Returns matching conversations with a snippet. Use get_conversation to read one.',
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
      description: 'Read one conversation by id: status, engine and its messages in order (role "user" for what was sent, "assistant" for AI replies), each trimmed. Does not mark it as read.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Conversation id from list_conversations or search_conversations.' },
          max_messages: { type: 'integer', minimum: 1, maximum: 100, default: 30, description: 'Return only the newest this many messages.' },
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
          const data = await api.result(token, id, { collect: false });
          const messages = mergeMessages([], data && data.messages);
          const max = clampLimit(input.max_messages, 30, 100);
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
  ];
}
