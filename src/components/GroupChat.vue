<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { uploadImage, uploadVideo } from '../lib/api.js';
import { isAttachableImage, shrinkImage, ATTACH_MAX_COUNT, ATTACH_MAX_BYTES } from '../lib/attachImage.js';
import { isAttachableVideo, VIDEO_MAX_BYTES, VIDEO_MAX_COUNT } from '../lib/attachVideo.js';
import { compressVideo } from '../lib/compressVideo.js';
import {
  definitelyNotWritten, deliveryLabel, driveAttachmentHref, participantName,
  PARTICIPANTS, readGroup, sendGroup,
} from '../lib/groupChat.js';
import { mentionQuery, mentionCandidates, applyMention } from '../lib/mention.js';

const props = defineProps({
  sessionToken: { type: String, required: true },
  groupId: { type: String, default: null },
});
const emit = defineEmits(['unauthorized']);

const room = ref(null);
const messages = ref([]);
const cursor = ref(null);
let expandedHistory = false;
const reading = ref(false);
const readingMore = ref(false);
const sending = ref(false);
const error = ref('');
const uploadError = ref('');
const draft = ref('');
const files = ref([]);
const composer = ref(null);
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
const POLL_MS = 15000;
const MAX_PAGES_PER_REFRESH = 4;
const MAX_TEXT = 20000;
const UNKNOWN_KEY = 'ai:group-send-check:v1';

const messageRows = computed(() => {
  const rows = new Map();
  for (const msg of messages.value) if (msg?.id) rows.set(msg.id, msg);
  return Array.from(rows.values()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
});
const filesBusy = computed(() => files.value.some((f) => f.uploading));
const filesFailed = computed(() => files.value.some((f) => f.error));
const maySend = computed(() => !!room.value && !sending.value && !currentAttempt.value
  && !filesBusy.value && !filesFailed.value && (draft.value.trim().length > 0 || files.value.some((f) => f.fileId))
  && draft.value.length <= MAX_TEXT);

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

async function refreshRoom({ background = false, more = false } = {}) {
  const groupId = props.groupId;
  if (!groupId || reading.value || readingMore.value || (more && !cursor.value)) return;
  const opening = epoch;
  const request = ++readSeq;
  const stale = () => !current(groupId, opening) || request !== readSeq;
  if (more) readingMore.value = true;
  else reading.value = true;
  try {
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
    room.value = page.group;
    const pendingId = currentAttempt.value?.clientMessageId;
    if (pendingId && incoming.some((m) => m.clientMessageId === pendingId && m.author === 'user')) {
      settleAttempt(groupId, pendingId);
    }
    messages.value = more ? [...messages.value, ...incoming] : incoming;
    expandedHistory = more;
    cursor.value = next;
    if (error.value === 'グループを更新できませんでした。') error.value = '';
  } catch (err) {
    if (stale()) return;
    showAuth(err);
    if (!background || !error.value) error.value = 'グループを更新できませんでした。';
  } finally {
    if (current(groupId, opening)) {
      if (more) readingMore.value = false;
      else reading.value = false;
    }
  }
}

watch(() => props.groupId, (groupId, previous) => {
  if (previous) roomDrafts.set(previous, { draft: draft.value, files: files.value });
  epoch += 1;
  room.value = null;
  messages.value = [];
  expandedHistory = false;
  cursor.value = null;
  reading.value = false;
  readingMore.value = false;
  sending.value = false;
  error.value = '';
  uploadError.value = '';
  const saved = roomDrafts.get(groupId);
  draft.value = saved?.draft || '';
  files.value = saved?.files || [];
  const unknown = readUnknown();
  const pending = groupId && Object.hasOwn(unknown, groupId) ? unknown[groupId] : null;
  currentAttempt.value = sendAttempts.get(groupId) || (pending ? { clientMessageId: pending } : null);
  if (groupId) void refreshRoom();
}, { immediate: true });

async function submit({ check = false } = {}) {
  const groupId = props.groupId;
  const opening = epoch;
  if (!groupId || !room.value || sending.value) return;
  if (!check && !maySend.value) return;
  const attempt = check ? sendAttempts.get(groupId) : {
    clientMessageId: freshId(),
    text: draft.value,
    attachments: files.value.map((f) => ({ fileId: f.fileId })),
  };
  if (!attempt) { await refreshRoom(); return; }
  sendAttempts.set(groupId, attempt);
  currentAttempt.value = attempt;
  setUnknown(groupId, attempt.clientMessageId);
  sending.value = true;
  error.value = '';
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
      error.value = '送信できませんでした。入力と添付は残っています。';
    } else {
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

function insertMention(target) {
  const input = composer.value;
  const start = input?.selectionStart ?? draft.value.length;
  const end = input?.selectionEnd ?? start;
  const prefix = draft.value.slice(0, start);
  const token = (prefix && !/\s$/u.test(prefix) ? ' ' : '') + '@' + target + ' ';
  draft.value = prefix + token + draft.value.slice(end);
  void nextTick(() => { input?.focus(); input?.setSelectionRange(start + token.length, start + token.length); });
}

async function selectFiles(event) {
  const selection = Array.from(event.target.files || []);
  event.target.value = '';
  const groupId = props.groupId;
  const opening = epoch;
  if (!groupId || !room.value || currentAttempt.value || filesBusy.value) return;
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
    scoped.push({ id, name: file.name, video, uploading: true });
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

function removeFile(item) {
  const idx = files.value.findIndex((f) => f.id === item.id);
  if (idx >= 0) files.value.splice(idx, 1);
}

async function refresh() {
  await refreshRoom();
}

onMounted(() => {
  pollTimer = setInterval(() => {
    // Long conversations are paged on demand. Never discard pages the user
    // explicitly opened simply because a background refresh reached its cap.
    if (document.visibilityState !== 'hidden' && !sending.value && !cursor.value && !expandedHistory) {
      void refreshRoom({ background: true });
    }
  }, POLL_MS);
});

onBeforeUnmount(() => {
  alive = false;
  clearInterval(pollTimer);
});
</script>

<template>
  <section class="group-chat" aria-label="グループチャット">
    <header class="group-header">
      <h1>{{ room ? room.title : 'グループ' }}</h1>
      <button type="button" :disabled="reading" @click="refresh">更新</button>
    </header>
    <ul class="group-members" aria-label="参加者">
      <li v-for="name in PARTICIPANTS" :key="name">{{ name }}</li>
    </ul>

      <div class="group-thread">
        <p v-if="!room && reading" class="meta" role="status">グループを読み込んでいます…</p>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <template v-if="room">
          <p v-if="!messageRows.length" class="meta">まだ発言がありません。</p>
          <ol v-else class="group-messages" aria-label="発言">
            <li v-for="msg in messageRows" :key="msg.id" class="group-message">
              <div class="group-message-meta"><strong>{{ participantName(msg.author) }}</strong> <time v-if="msg.createdAt" :datetime="msg.createdAt">{{ new Date(msg.createdAt).toLocaleString('ja-JP') }}</time></div>
              <p v-if="msg.text" class="group-message-body">{{ msg.text }}</p>
              <ul v-if="msg.attachments?.length" class="group-files">
                <li v-for="(a, index) in msg.attachments" :key="a.fileId || index">
                  <a v-if="driveAttachmentHref(a.url)" :href="driveAttachmentHref(a.url)" target="_blank" rel="noopener noreferrer">{{ a.name || '添付ファイル' }}</a>
                  <span v-else>{{ a.name || '添付ファイル' }}（リンクを開けません）</span>
                </li>
              </ul>
              <ul v-if="msg.deliveries?.length" class="group-deliveries" aria-label="配信状況">
                <li v-for="status in msg.deliveries" :key="status.recipient">{{ participantName(status.recipient) }}：{{ deliveryLabel(status.state) }}</li>
              </ul>
            </li>
          </ol>
          <button v-if="cursor" type="button" :disabled="readingMore || reading" @click="refreshRoom({ more: true })">次の発言を表示</button>

          <p v-if="currentAttempt && !sending" class="meta" role="status">送信結果が未確認です。別の依頼としての再送は行いません。</p>
          <button v-if="currentAttempt && !sending" type="button" :disabled="reading" @click="submit({ check: true })">送信状況を確認</button>
          <form class="group-composer" @submit.prevent="submit()">
            <div class="group-mentions" aria-label="宛先を挿入">
              <button v-for="target in ['Duet', 'Muse', 'Instinct', 'all']" :key="target" type="button" :disabled="sending || !!currentAttempt" @click="insertMention(target)">{{ '@' + target }}</button>
            </div>
            <div v-if="mentionPick && mentionList.length" class="mention-picker" role="listbox" aria-label="メンション候補">
              <button v-for="(name, i) in mentionList" :key="name" type="button" role="option"
                :aria-selected="i === mentionPick.index" :class="{ active: i === mentionPick.index }"
                @mousedown.prevent="pickMention(name)">{{ '@' + name }}</button>
            </div>
            <label for="group-message">発言</label>
            <textarea id="group-message" ref="composer" v-model="draft" rows="4" :maxlength="MAX_TEXT" :disabled="sending || !!currentAttempt" aria-describedby="group-message-help" @input="updateMentionPick" @click="updateMentionPick" @keydown="onComposerKeydown" @blur="mentionPick = null"></textarea>
            <small id="group-message-help" class="meta">メンションなしは記録のみ。@all は3人に送ります。</small>
            <label for="group-attachments">添付（画像・動画）</label>
            <input id="group-attachments" type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm" :disabled="filesBusy || !!currentAttempt" @change="selectFiles" />
            <small class="meta">添付は従来どおり、Driveのリンクを知っている人が開けます。</small>
            <ul v-if="files.length" class="group-files" aria-label="送信前の添付">
              <li v-for="file in files" :key="file.id">
                {{ file.name }}<span v-if="file.uploading">（保存中）</span><span v-else-if="file.error">（保存に失敗）</span>
                <button type="button" :aria-label="file.name + ' を外す'" :disabled="file.uploading || !!currentAttempt" @click="removeFile(file)">外す</button>
              </li>
            </ul>
            <p v-if="uploadError" class="error" role="alert">{{ uploadError }}</p>
            <button class="primary-btn" type="submit" :disabled="!maySend">{{ sending ? '送信中…' : '送信' }}</button>
          </form>
        </template>
      </div>
  </section>
</template>

<style scoped>
.group-chat { max-width: 70rem; margin-inline: auto; padding: .75rem; }
.group-header { display: flex; align-items: center; justify-content: space-between; gap: .75rem; }
.group-header h1, .group-thread h2 { margin: 0; overflow-wrap: anywhere; }
.group-members, .group-messages, .group-files, .group-deliveries { list-style: none; padding-left: 0; }
.group-members, .group-deliveries, .group-mentions { display: flex; flex-wrap: wrap; gap: .35rem .75rem; }
.group-members li { border: 1px solid var(--border, #b8b8bf); border-radius: 1rem; padding: .15rem .6rem; }
.group-composer { display: grid; gap: .45rem; }
.group-thread { min-width: 0; }
.group-thread textarea { box-sizing: border-box; width: 100%; }
.group-message { padding: .65rem .75rem; border-block-start: 1px solid var(--border, #b8b8bf); overflow-wrap: anywhere; }
.group-message-meta { display: flex; flex-wrap: wrap; gap: .3rem .75rem; align-items: baseline; }
.group-message-meta time, .group-deliveries { font-size: .85em; }
.group-message-body { white-space: pre-wrap; margin: .4rem 0; }
.group-composer button[type="submit"] { justify-self: end; }
.mention-picker { display: flex; flex-wrap: wrap; gap: .35rem; }
.mention-picker button.active { font-weight: bold; outline: 2px solid currentColor; }
</style>
