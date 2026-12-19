<script setup>
import { ref } from 'vue';
import { formatDateTime } from '../lib/chat.js';
import { drivePreviewUrl } from '../lib/attachVideo.js';

// 会話のメッセージ一覧 (吹き出し)。通常会話もグループ会話もこれを使う。
// messages: [{ key, direction: 'out'|'in', text, html, at, sep,
//              sendState, senderName, metaExtra, attachments }]
// senderName / metaExtra はグループ会話だけが使う小さな追加。
defineProps({
  messages: { type: Array, default: () => [] },
  waiting: { type: Boolean, default: false },
});
const emit = defineEmits(['quote']);

const copiedKey = ref('');
let copiedTimer = null;
async function copyReply(m) {
  const text = String(m.text || '');
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(ta);
  }
  if (!ok) return;
  copiedKey.value = m.key;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copiedKey.value = ''; }, 1500);
}

function onAttachmentError(e) {
  const img = e.target;
  const link = img && typeof img.closest === 'function' ? img.closest('a') : null;
  if (link) link.style.display = 'none';
  else if (img) img.style.display = 'none';
}
</script>

<template>
  <div class="messages">
    <template v-for="m in messages" :key="m.key">
      <div v-if="m.sep" class="date-sep" role="separator"><span>{{ m.sep }}</span></div>
      <div class="bubble" :class="[m.direction, { 'send-pending': m.sendState }]">
        <span v-if="m.senderName" class="bubble-sender">{{ m.senderName }}</span>
        <div v-if="m.html !== null && m.html !== undefined" class="md-body" v-html="m.html"></div>
        <template v-else>{{ m.text }}</template><span class="bubble-meta">{{ formatDateTime(m.at) }}<template v-if="m.metaExtra">　{{ m.metaExtra }}</template>
          <span v-if="m.sendState" class="status-chip pending bubble-send-status" role="status">{{ m.sendState }}</span>
        </span>
        <div v-if="m.direction === 'in' && m.text" class="bubble-actions">
          <button class="bubble-quote" type="button" @click="emit('quote', m)">引用して返信</button>
          <button class="copy-btn" type="button" aria-label="この返信をコピー" @click="copyReply(m)">{{ copiedKey === m.key ? 'コピーしました' : 'コピー' }}</button>
        </div>
        <span v-if="m.attachments && m.attachments.length" class="bubble-attachments">
          <template v-for="(a, j) in m.attachments" :key="j">
            <iframe
              v-if="a.video && a.fileId"
              class="attachment-video"
              :src="drivePreviewUrl(a.fileId)"
              :title="a.name || '添付動画'"
              allow="autoplay"
              allowfullscreen
            ></iframe>
            <a
              v-else-if="a.href || a.url"
              class="attachment-link"
              :href="a.href || a.url"
              target="_blank"
              rel="noopener noreferrer"
            ><img
              class="attachment-img"
              :src="a.url"
              :alt="a.name || '添付画像'"
              loading="lazy"
              @error="onAttachmentError"
            /></a>
            <span v-else>{{ a.name || '添付ファイル' }}（リンクを開けません）</span>
          </template>
        </span>
      </div>
    </template>
    <p v-if="waiting" class="pending-note"><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>返信を待っています（目安1〜2分、最大10分）</p>
  </div>
</template>

<style scoped>
/* グループ会話の送信者名だけの小さな追加。通常の吹き出しの流儀に合わせる。 */
.bubble-sender {
  display: block;
  font-size: 0.72rem;
  font-weight: 700;
  color: var(--muted);
  margin-bottom: 2px;
}
</style>
