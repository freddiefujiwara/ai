<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { uploadImage, uploadVideo } from '../lib/api.js';
import { isAttachableImage, shrinkImage, ATTACH_MAX_COUNT, ATTACH_MAX_BYTES } from '../lib/attachImage.js';
import { isAttachableVideo, VIDEO_MAX_BYTES, VIDEO_MAX_COUNT } from '../lib/attachVideo.js';
import { compressVideo } from '../lib/compressVideo.js';
import {
  definitelyNotWritten, driveAttachmentHref, participantName,
  readGroup, readGroupZeConfig, sendGroup,
} from '../lib/groupChat.js';
import { createZeReader, createZeSubscription } from '../lib/zeGroup.js';
import { MENTION_OPTIONS, mentionQuery, mentionCandidates, applyMention } from '../lib/mention.js';
import { renderMarkdown } from '../lib/markdown.js';
import { withDateSeparators } from '../lib/dateSep.js';
import { buildMeter } from '../lib/meter.js';
import { waitStatus } from '../lib/waitStatus.js';
import { quotedDraft } from '../lib/quote.js';
import { deleteLocalThread, groupCacheScope, loadLocalGroup, saveLocalGroup } from '../lib/localDb.js';
import ThreadHead from './ThreadHead.vue';
import MessageList from './MessageList.vue';
import Composer from './Composer.vue';

const props = defineProps({
  sessionToken: { type: String, required: true },
  groupId: { type: String, default: null },
  isWide: { type: Boolean, default: false },
  enterSends: { type: Boolean, default: true },
  canSend: { type: Boolean, default: true },
});
const emit = defineEmits(['unauthorized', 'update:enterSends']);

const screen = ref(null);
const atLatest = ref(true);
const room = ref(null);
const messages = ref([]);
const cursor = ref(null);
let expandedHistory = false;
let cacheScope = null;
const hydrating = ref(false);
const reading = ref(false);
const readingMore = ref(false);
const sending = ref(false);
const error = ref('');
const failedSend = ref(false);
const uploadError = ref('');
const draft = ref('');
const files = ref([]);
const composerComp = ref(null);
const composer = computed(() => composerComp.value?.textarea || null);
const mentionPick = ref(null); // { start, query, index } | null
const mentionList = computed(() => mentionPick.value ? mentionCandidates(mentionPick.value.query) : []);
// Per-room drafts live only in memory and never enter the individual outbox.
const roomDrafts = new Map();
const sendAttempts = new Map();
const currentAttempt = ref(null);
let alive = true;
let epoch = 0;
let readSeq = 0;
let fileSeq = 0;
let pollTimer = null;
// ze group store (task 05): config/token live in memory only. Null
// config, an expired token that cannot refresh, or any ze failure
// falls back to the GAS group_read path below.
let zeConfig = null;
let zeRoomId = null;
let zeHeadSeq = 0;
let zeSubscription = null;
// UrlFetch 上限対策: グループ画面の定期取得は15秒から60秒へ落とす。
// 非表示タブではタイマー自体を止め、戻ってきたらその場で1回
// 取り直してから再開する (onVisibilityChange)。
const POLL_MS = 60_000;
const MAX_PAGES_PER_REFRESH = 4;
const MAX_TEXT = 18000; // 通常会話のグループ上限 (App の PROMPT_LIMITS) と同じ
const UNKNOWN_KEY = 'ai:group-send-check:v1';

const messageRows = computed(() => {
  const rows = new Map();
  for (const msg of messages.value) if (msg?.id) rows.set(msg.id, msg);
  return Array.from(rows.values()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
});
const composerAttachments = computed(() => files.value.map((f) => ({
  ...f, key: f.id, thumb: f.previewUrl || '', removeDisabled: f.uploading || !!currentAttempt.value,
})));
const filesBusy = computed(() => files.value.some((f) => f.uploading));
const filesFailed = computed(() => files.value.some((f) => f.error));
const maySend = computed(() => props.canSend && !!room.value && !sending.value && !currentAttempt.value
  && !filesBusy.value && !filesFailed.value && (draft.value.trim().length > 0 || files.value.some((f) => f.fileId))
  && draft.value.length <= MAX_TEXT);

const WAITING_STATES = new Set(['pending', 'sent', 'receipt', 'reply']);
const awaitingReply = computed(() => messageRows.value.some((m) =>
  (m.deliveries || []).some((d) => WAITING_STATES.has(d.state))));
const waitingForReply = computed(() => awaitingReply.value && !sending.value);
const threadStatusChip = computed(() => {
  if (!room.value || sending.value) return null;
  const outs = messageRows.value.filter((m) => m.author === 'user');
  const lastOut = outs[outs.length - 1];
  const status = awaitingReply.value ? 'pending'
    : messageRows.value.some((m) => m.author !== 'user'
      && (!lastOut || String(m.createdAt) >= String(lastOut.createdAt))) ? 'replied' : 'sent';
  return waitStatus({ status, since: lastOut?.createdAt || '', now: Date.now() });
});
const displayRows = computed(() => {
  const rows = messageRows.value.map((msg) => ({
    key: msg.id,
    direction: msg.author === 'user' ? 'out' : 'in',
    text: msg.text || '',
    at: msg.createdAt,
    html: msg.author === 'user' ? null : renderMarkdown(msg.text || ''),
    senderName: msg.author === 'user' ? '' : participantName(msg.author),
    attachments: (msg.attachments || []).map((a) => ({ ...a, href: driveAttachmentHref(a.url) || '', video: false })),
  }));
  // 送信中は通常会話と同じ仮吹き出し (送信中バッジ付き) を出す。
  const attempt = currentAttempt.value;
  if (sending.value && attempt?.text !== undefined
    && !messageRows.value.some((m) => m.clientMessageId === attempt.clientMessageId)) {
    rows.push({
      key: 'optimistic-' + attempt.clientMessageId, direction: 'out', text: attempt.text,
      at: attempt.at || new Date().toISOString(), html: null, senderName: '',
      sendState: '送信中', attachments: attempt.displayAttachments || [],
    });
  }
  return withDateSeparators(rows);
});
const threadMeter = computed(() => buildMeter({
  messages: messageRows.value.map((m) => ({ direction: m.author === 'user' ? 'out' : 'in', text: m.text || '', at: m.createdAt })),
  draft: draft.value,
  engine: 'group',
  startedAt: messageRows.value[0]?.createdAt || '',
  now: Date.now(),
}));
function quoteReply(msg) {
  const quote = quotedDraft(draft.value, msg.text);
  const speaker = msg.senderName;
  // Quoted lines don't route replies. Put the editable mention on its own line.
  draft.value = speaker !== 'all' && MENTION_OPTIONS.includes(speaker)
    ? `${quote.trimEnd()}\n@${speaker} ` : quote;
  mentionPick.value = null;
  void nextTick(() => { composer.value?.focus(); composer.value?.setSelectionRange(draft.value.length, draft.value.length); });
}

function freshId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const current = (groupId, opening = epoch) => alive && epoch === opening && groupId === props.groupId;
function showAuth(err) {
  if (alive && err?.message === 'unauthorized') emit('unauthorized', err);
}

function readUnknown() {
  try {
    const value = JSON.parse(sessionStorage.getItem(UNKNOWN_KEY) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function setUnknown(groupId, messageId) {
  const pending = Object.assign(Object.create(null), readUnknown());
  if (messageId) pending[groupId] = messageId;
  else delete pending[groupId];
  try { sessionStorage.setItem(UNKNOWN_KEY, JSON.stringify(pending)); } catch { /* optional reconciliation on reload */ }
}

function clearDraft(groupId) {
  roomDrafts.delete(groupId);
  if (current(groupId)) {
    draft.value = '';
    files.value = [];
  }
}

function settleAttempt(groupId, id) {
  const attempt = sendAttempts.get(groupId);
  if (attempt?.clientMessageId === id) clearDraft(groupId);
  sendAttempts.delete(groupId);
  setUnknown(groupId, null);
  if (current(groupId) && currentAttempt.value?.clientMessageId === id) {
    currentAttempt.value = null;
    error.value = '';
  }
}

function ensurePage(groupId, data) {
  if (data.group?.id !== groupId || !Array.isArray(data.messages)) throw new Error('invalid_group_read');
}

function stopZe() {
  zeSubscription?.stop();
  zeSubscription = null;
  zeConfig = null;
  zeRoomId = null;
  zeHeadSeq = 0;
}

async function zeConfigFor(groupId) {
  if (zeConfig && zeRoomId === groupId && Date.now() < zeConfig.expiresAtMs - 60_000) {
    return zeConfig.enabled ? zeConfig : null;
  }
  try {
    const res = await readGroupZeConfig(props.sessionToken, groupId, { retries: 0 });
    if (res.ze?.enabled && res.ze.baseUrl && res.ze.token) {
      zeConfig = {
        ...res.ze, group: res.group || null,
        expiresAtMs: Date.parse(res.ze.expiresAt) || Date.now() + 600_000,
      };
    } else {
      // Flag off for this room: do not ask GAS again for 5 minutes.
      zeConfig = { enabled: false, expiresAtMs: Date.now() + 300_000 };
    }
  } catch {
    // Old GAS without the action, or a transient failure: stay on
    // group_read and retry the config in 5 minutes.
    zeConfig = { enabled: false, expiresAtMs: Date.now() + 300_000 };
  }
  zeRoomId = groupId;
  return zeConfig.enabled ? zeConfig : null;
}

// Returns true when ze served the room. Throws/false means the
// caller falls back to GAS group_read.
async function refreshZeRoom(groupId, opening, stale) {
  const config = await zeConfigFor(groupId);
  if (!config || stale()) return false;
  const reader = createZeReader({
    baseUrl: config.baseUrl, token: config.token, roomId: groupId,
  });
  const data = await reader.readAll();
  if (stale()) return true;
  // An empty ledger means backfill has not run for this room yet;
  // the GAS path still has the history, so stay on it.
  if (data.headSeq === 0 || data.messages.length === 0) return false;
  const openingRoom = !room.value;
  const follow = openingRoom || latestVisible();
  room.value = config.group || room.value || { id: groupId, title: 'グループ' };
  const pendingId = currentAttempt.value?.clientMessageId;
  if (pendingId && data.messages.some((m) => m.clientMessageId === pendingId && m.author === 'user')) {
    settleAttempt(groupId, pendingId);
  }
  messages.value = data.messages;
  expandedHistory = false;
  cursor.value = null;
  zeHeadSeq = data.headSeq;
  if (cacheScope) void saveLocalGroup(groupId, cacheScope, room.value, messages.value).catch(() => {});
  if (error.value === 'グループを更新できませんでした。') error.value = '';
  if (!zeSubscription) {
    zeSubscription = createZeSubscription({
      getConfig: async () => {
        const fresh = await zeConfigFor(groupId);
        return fresh ? { baseUrl: fresh.baseUrl, token: fresh.token, roomId: groupId } : null;
      },
      onHead: (seq) => {
        if (seq > zeHeadSeq && current(groupId, opening)
          && document.visibilityState !== 'hidden' && !sending.value) {
          void refreshRoom({ background: true });
        }
      },
    });
    zeSubscription.start();
  }
  if (follow) await scrollToLatest();
  else {
    await nextTick();
    if (!stale()) updateAtLatest();
  }
  return true;
}

async function refreshRoom({ background = false, more = false } = {}) {
  const groupId = props.groupId;
  if (!groupId || reading.value || readingMore.value || (more && !cursor.value)) return;
  const opening = epoch;
  const request = ++readSeq;
  const stale = () => !current(groupId, opening) || request !== readSeq;
  if (more) readingMore.value = true;
  else reading.value = true;
  try {
    if (!more) {
      try {
        if (await refreshZeRoom(groupId, opening, stale)) return;
      } catch { /* ze unavailable: fall back to GAS group_read */ }
      if (stale()) return;
    }
    let page = await readGroup(props.sessionToken, groupId, more ? cursor.value : null);
    if (stale()) return;
    ensurePage(groupId, page);
    const incoming = [...page.messages];
    let next = page.nextCursor || null;
    const seen = new Set();
    // Slack pages are ascending. A bounded sweep normally discovers the
    // latest replies; longer histories can continue from the returned cursor.
    for (let n = 1; !more && next && n < MAX_PAGES_PER_REFRESH && !seen.has(next); n++) {
      seen.add(next);
      page = await readGroup(props.sessionToken, groupId, next);
      if (stale()) return;
      ensurePage(groupId, page);
      incoming.push(...page.messages);
      next = page.nextCursor || null;
    }
    // Measure before updating the DOM: a newly added bubble is not visible yet.
    const openingRoom = !room.value;
    const previousLatest = messageRows.value.at(-1)?.id;
    const follow = !more && (openingRoom || latestVisible());
    const snapshotChanged = openingRoom || JSON.stringify([room.value, messages.value]) !== JSON.stringify([page.group, incoming]);
    room.value = page.group;
    const pendingId = currentAttempt.value?.clientMessageId;
    if (pendingId && incoming.some((m) => m.clientMessageId === pendingId && m.author === 'user')) {
      settleAttempt(groupId, pendingId);
    }
    messages.value = more ? [...messages.value, ...incoming] : incoming;
    expandedHistory = more;
    cursor.value = next;
    // A saved cursor can expire. Cache only complete initial sweeps, never an
    // incomplete slice or rows loaded using an older cursor.
    if (!more && !next && cacheScope && snapshotChanged) void saveLocalGroup(groupId, cacheScope, room.value, messages.value).catch(() => {});
    if (error.value === 'グループを更新できませんでした。') error.value = '';
    if (follow && (openingRoom || previousLatest !== messageRows.value.at(-1)?.id)) {
      await scrollToLatest();
    } else {
      await nextTick();
      if (!stale()) updateAtLatest();
    }
  } catch (err) {
    if (stale()) return;
    showAuth(err);
    if (err?.message === 'group not found') {
      room.value = null;
      messages.value = [];
      cursor.value = null;
      void deleteLocalThread(groupId).catch(() => {});
    }
    if (!background || !room.value) error.value = 'グループを更新できませんでした。';
  } finally {
    if (current(groupId, opening)) {
      if (more) readingMore.value = false;
      else reading.value = false;
    }
  }
}

watch(() => props.groupId, async (groupId, previous) => {
  stopZe();
  if (previous) roomDrafts.set(previous, { draft: draft.value, files: files.value });
  const opening = ++epoch;
  cacheScope = null;
  room.value = null;
  messages.value = [];
  expandedHistory = false;
  cursor.value = null;
  hydrating.value = false;
  reading.value = false;
  readingMore.value = false;
  sending.value = false;
  atLatest.value = true;
  failedSend.value = false;
  mentionPick.value = null;
  error.value = '';
  uploadError.value = '';
  const saved = roomDrafts.get(groupId);
  let stored = '';
  try { stored = sessionStorage.getItem('ai:group-draft:' + groupId) || ''; } catch { /* optional */ }
  draft.value = saved?.draft || stored;
  files.value = saved?.files || [];
  const unknown = readUnknown();
  const pending = groupId && Object.hasOwn(unknown, groupId) ? unknown[groupId] : null;
  currentAttempt.value = sendAttempts.get(groupId) || (pending ? { clientMessageId: pending } : null);
  if (!groupId) return;
  let scope, cached;
  if (globalThis.indexedDB && globalThis.crypto?.subtle) {
    hydrating.value = true;
    try {
      scope = await groupCacheScope(props.sessionToken);
      cached = await loadLocalGroup(groupId, scope);
    } catch { /* IndexedDB unavailable: use the network. */ }
    if (!current(groupId, opening)) return;
    hydrating.value = false;
    cacheScope = scope;
  }
  if (cached) {
    room.value = cached.group;
    messages.value = cached.messages;
    await scrollToLatest();
    if (!current(groupId, opening)) return;
  }
  void refreshRoom({ background: !!cached });
}, { immediate: true });

async function submit({ check = false } = {}) {
  const groupId = props.groupId;
  const opening = epoch;
  if (!groupId || !room.value || sending.value || !props.canSend) return;
  if (!check && !maySend.value) return;
  const attempt = check ? sendAttempts.get(groupId) : {
    clientMessageId: freshId(),
    text: draft.value,
    at: new Date().toISOString(),
    attachments: files.value.map((f) => ({ fileId: f.fileId })),
    displayAttachments: files.value.map((f) => ({ name: f.name, url: f.previewUrl || '', href: f.previewUrl || '' })),
    savedFiles: files.value,
  };
  if (!check) { draft.value = ''; files.value = []; } // 通常会話と同じく送信で入力欄を空ける
  if (!attempt) { await refreshRoom(); return; }
  sendAttempts.set(groupId, attempt);
  currentAttempt.value = attempt;
  setUnknown(groupId, attempt.clientMessageId);
  sending.value = true;
  error.value = '';
  failedSend.value = false;
  void scrollToLatest();
  try {
    const { message } = await sendGroup(props.sessionToken, groupId, attempt);
    if (!alive) return;
    if (!message?.id || message.author !== 'user') throw new Error('invalid_group_send');
    settleAttempt(groupId, attempt.clientMessageId);
    if (current(groupId, opening)) {
      messages.value = [...messages.value.filter((m) => m.id !== message.id), message];
      // Ignore any group_read started before this send was confirmed.
      readSeq += 1;
    }
  } catch (err) {
    if (!current(groupId, opening) || currentAttempt.value?.clientMessageId !== attempt.clientMessageId) return;
    showAuth(err);
    if (!check && definitelyNotWritten(err)) {
      sendAttempts.delete(groupId);
      setUnknown(groupId, null);
      currentAttempt.value = null;
      draft.value = attempt.text;
      files.value = attempt.savedFiles || [];
      failedSend.value = true;
    } else {
      if (!check) { draft.value = attempt.text; files.value = attempt.savedFiles || []; }
      error.value = '送信結果を確認できませんでした。新しい依頼として送り直さず、下のボタンで同じ送信を確認できます。';
    }
  } finally {
    if (current(groupId, opening)) {
      sending.value = false;
      await refreshRoom({ background: true });
    }
  }
}

function updateMentionPick() {
  const input = composer.value;
  const caret = input?.selectionStart ?? draft.value.length;
  const found = mentionQuery(draft.value, caret);
  mentionPick.value = found && mentionCandidates(found.query).length
    ? { ...found, index: 0 } : null;
}

function pickMention(name) {
  const input = composer.value;
  const caret = input?.selectionStart ?? draft.value.length;
  const pick = mentionPick.value;
  if (!pick) return;
  const applied = applyMention(draft.value, pick.start, caret, name);
  draft.value = applied.text;
  mentionPick.value = null;
  void nextTick(() => { input?.focus(); input?.setSelectionRange(applied.caret, applied.caret); });
}

function onComposerKeydown(e) {
  if (!mentionPick.value || e.isComposing) return;
  const list = mentionList.value;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const delta = e.key === 'ArrowDown' ? 1 : -1;
    mentionPick.value = { ...mentionPick.value, index: (mentionPick.value.index + delta + list.length) % list.length };
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    pickMention(list[mentionPick.value.index]);
  } else if (e.key === 'Escape') {
    mentionPick.value = null;
  }
}
function onComposerKeydownAll(e) {
  onComposerKeydown(e);
  if (e.defaultPrevented || e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  const modified = e.metaKey || e.ctrlKey;
  if (modified || (props.isWide && props.enterSends && !e.shiftKey && !e.altKey)) {
    e.preventDefault();
    void submit();
  }
}

async function selectFiles(event) {
  const selection = Array.from(event.target.files || []);
  event.target.value = '';
  await acceptFiles(selection);
}
function onPaste(e) {
  const list = Array.from(e.clipboardData?.files || []);
  if (list.length) { e.preventDefault(); void acceptFiles(list); }
}
function onDrop(e) {
  const list = Array.from(e.dataTransfer?.files || []);
  if (list.length) void acceptFiles(list);
}
async function acceptFiles(selection) {
  const groupId = props.groupId;
  const opening = epoch;
  if (!groupId || !room.value || currentAttempt.value || filesBusy.value || !props.canSend) return;
  uploadError.value = '';
  for (const file of selection) {
    if (!current(groupId, opening)) return;
    const video = isAttachableVideo(file);
    if (files.value.length >= ATTACH_MAX_COUNT) {
      uploadError.value = '添付は4件までです。';
      break;
    }
    if (!video && !isAttachableImage(file)) {
      uploadError.value = '添付は PNG / JPEG / WebP / GIF / MP4 / MOV / WebM に対応しています。';
      continue;
    }
    if (video && (file.size > VIDEO_MAX_BYTES || files.value.filter((f) => f.video).length >= VIDEO_MAX_COUNT)) {
      uploadError.value = '動画は100MB以下、1本までです。';
      continue;
    }
    if (!video && file.type === 'image/gif' && file.size > ATTACH_MAX_BYTES) {
      uploadError.value = 'GIFは10MBまでです。';
      continue;
    }
    const id = ++fileSeq;
    const scoped = files.value;
    scoped.push({ id, name: file.name, video, uploading: true, previewUrl: file.type.startsWith('image/') ? URL.createObjectURL ? URL.createObjectURL(file) : '' : '' });
    const item = scoped.at(-1);
    try {
      const result = video
        ? await uploadVideo(props.sessionToken, (await compressVideo(file)).file, { retries: 0 })
        : await uploadImage(props.sessionToken, await shrinkImage(file), { retries: 0 });
      if (!result?.attachment?.fileId) throw new Error('invalid_upload');
      item.fileId = result.attachment.fileId;
      item.name = result.attachment.name || item.name;
    } catch (err) {
      showAuth(err);
      item.error = true;
    } finally {
      item.uploading = false;
    }
  }
}

function resizeComposer() {
  const el = composer.value;
  if (!el || typeof el.scrollHeight !== 'number') return;
  el.style.height = 'auto';
  if (!el.scrollHeight) { el.style.height = ''; return; }
  const max = Math.min(200, Math.round((window.innerHeight || 600) * 0.4));
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
  el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
}
watch(draft, () => {
  void nextTick(resizeComposer);
  try {
    if (props.groupId) {
      if (draft.value) sessionStorage.setItem('ai:group-draft:' + props.groupId, draft.value);
      else sessionStorage.removeItem('ai:group-draft:' + props.groupId);
    }
  } catch { /* optional */ }
});
async function scrollToLatest() {
  const opening = epoch;
  await nextTick();
  if (!alive || epoch !== opening) return;
  const el = screen.value?.querySelector('.messages');
  if (el) el.scrollTop = el.scrollHeight;
  updateAtLatest();
}
function latestVisible() {
  const bubbles = screen.value?.querySelectorAll('.messages .bubble');
  const last = bubbles?.[bubbles.length - 1];
  if (!last) return true;
  const composerEl = screen.value.querySelector('.composer');
  const limit = composerEl ? composerEl.getBoundingClientRect().top : window.innerHeight;
  return last.getBoundingClientRect().bottom <= limit + 24;
}
function updateAtLatest() { atLatest.value = latestVisible(); }
function removeFile(item) {
  const idx = files.value.findIndex((f) => f.id === item.id);
  if (idx >= 0) files.value.splice(idx, 1);
}

function pollRoomInBackground() {
  // Long conversations are paged on demand. Never discard pages the user
  // explicitly opened simply because a background refresh reached its cap.
  if (!hydrating.value && document.visibilityState !== 'hidden' && !sending.value && !cursor.value && !expandedHistory) {
    void refreshRoom({ background: true });
  }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(pollRoomInBackground, POLL_MS);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

// 非表示の間は定期取得を止める (裏で UrlFetch を消費しない)。
// 前面に戻ったら、次回タイマーを待たずその場で取り直す。
function onVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    stopPolling();
    zeSubscription?.stop();
    zeSubscription = null;
    return;
  }
  pollRoomInBackground();
  startPolling();
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  startPolling();
});

onBeforeUnmount(() => {
  alive = false;
  document.removeEventListener('visibilitychange', onVisibilityChange);
  stopPolling();
  stopZe();
});
</script>

<template>
  <div ref="screen" class="thread-screen" aria-label="グループチャット">
    <ThreadHead
      :title="room ? room.title : 'グループ'"
      chip-label="グループ"
      chip-class="group"
      :status-chip="threadStatusChip"
      :meter="threadMeter"
    />
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div v-if="!room && reading" class="meta thread-loading" role="status" aria-busy="true">
      <p class="loading-line"><span class="spinner"></span>会話を読み込んでいます…</p>
      <div class="skeleton-cards" aria-hidden="true">
        <div class="skeleton-card skeleton-in"><span class="skeleton-bar"></span><span class="skeleton-bar skeleton-short"></span></div>
        <div class="skeleton-card skeleton-out"><span class="skeleton-bar skeleton-short"></span></div>
      </div>
    </div>
    <template v-if="room">
      <MessageList :messages="displayRows" :waiting="waitingForReply" @scroll.passive="updateAtLatest" @quote="quoteReply" />
      <button v-if="cursor" class="ghost-btn" type="button" :disabled="readingMore || reading" @click="refreshRoom({ more: true })">次の発言を表示</button>
      <div v-if="failedSend" class="send-failed" role="alert">
        <p class="send-failed-text"><strong>送信できませんでした。</strong> 入力欄には文を残してあります。</p>
        <button class="primary-btn send-retry" type="button" :disabled="!maySend" @click="submit()">再送</button>
      </div>
      <div v-if="currentAttempt && !sending" class="send-failed" role="alert">
        <p class="send-failed-text"><strong>送信結果が未確認です。</strong>別の依頼としての再送は行いません。</p>
        <button class="primary-btn send-retry" type="button" :disabled="reading || !canSend" @click="submit({ check: true })">送信状況を確認</button>
      </div>
      <Composer
        ref="composerComp"
        v-model="draft"
        textarea-id="group-message"
        aria-label="発言"
        :maxlength="MAX_TEXT"
        placeholder="グループへの発言を書く（@Muse / @Instinct / @Duet / @all）"
        :textarea-disabled="sending || !!currentAttempt"
        :sending="sending"
        :submit-disabled="!maySend"
        :attach-disabled="!canSend || filesBusy || !!currentAttempt"
        :attachments="composerAttachments"
        :attach-error="uploadError"
        :draft-limit="MAX_TEXT"
        :show-enter-toggle="isWide"
        :enter-sends="enterSends"
        :mention-list="mentionList"
        :mention-index="mentionPick ? mentionPick.index : -1"
        @submit="submit()"
        @input="updateMentionPick"
        @click="updateMentionPick"
        @keydown="onComposerKeydownAll"
        @blur="mentionPick = null"
        @paste="onPaste"
        @drop="onDrop"
        @attach-files="selectFiles"
        @remove-attachment="removeFile"
        @mention-pick="pickMention"
        @update:enter-sends="emit('update:enterSends', $event)"
      >
        <template #top>
          <button v-if="!atLatest && displayRows.length > 0" class="to-latest" type="button" aria-label="最新へ" @click="scrollToLatest">↓ 最新へ</button>
        </template>
      </Composer>
    </template>
  </div>
</template>
