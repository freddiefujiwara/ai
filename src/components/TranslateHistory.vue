<script setup>
import { computed } from 'vue';
import { formatDateTime, statusLabel } from '../lib/chat.js';
import { TRANSLATE_SOURCE_AUTO, detectLang, translateLangLabel, translateSnippet } from '../lib/translate.js';

const props = defineProps({
  entries: { type: Array, required: true },
  loading: Boolean,
  loadedOnce: Boolean,
  error: String,
  confirmDeleteAll: Boolean,
  deleteAllCountLabel: String,
  confirmDeleteId: String,
  // サーバーへの削除がまだ終わっていない会話のID。該当の行は
  // 「削除中」としてグレーアウトし、操作を無効化する。
  deletingIds: { type: Array, default: () => [] },
});

const deletingSet = computed(() => new Set(props.deletingIds));

const emit = defineEmits([
  'pick', 'ask-delete', 'confirm-delete', 'cancel-delete',
  'ask-delete-all', 'confirm-delete-all', 'cancel-delete-all',
]);

// 履歴の行に出す言語の組 (例: 英語→日本語)。原文言語が自動判定の
// 依頼では、原文の文字種からの推定で補う。どちらか欠けたら
// 分かる分だけを出す。
function historyLangPair(entry) {
  const src = entry.source === TRANSLATE_SOURCE_AUTO ? detectLang(entry.original) : entry.source;
  const parts = [];
  if (src) parts.push(translateLangLabel(src));
  if (entry.target) parts.push(translateLangLabel(entry.target));
  return parts.join('→');
}
</script>

<template>
  <section class="translate-history" :aria-busy="loading">
    <div class="translate-history-head">
      <h2 class="translate-history-title">翻訳履歴</h2>
      <button v-if="entries.length > 0 && !confirmDeleteAll" class="danger-btn" type="button" @click="emit('ask-delete-all')">全削除</button>
    </div>
    <div v-if="confirmDeleteAll" class="delete-confirm">
      <p>翻訳履歴をすべて（{{ deleteAllCountLabel }}）削除しますか？メッセージもすべて削除されます。</p>
      <div class="delete-confirm-actions">
        <button class="danger-btn" type="button" @click="emit('confirm-delete-all')">すべて削除</button>
        <button class="ghost-btn" type="button" @click="emit('cancel-delete-all')">キャンセル</button>
      </div>
    </div>
    <p v-if="error" class="error">{{ error }}</p>
    <div v-if="!loadedOnce && !error" class="meta history-loading" role="status" aria-busy="true">
      <p class="loading-line"><span class="spinner"></span>読み込んでいます…</p>
      <div class="skeleton-cards" aria-hidden="true">
        <div v-for="n in 2" :key="n" class="skeleton-card"><span class="skeleton-bar skeleton-title"></span><span class="skeleton-bar skeleton-short"></span></div>
      </div>
    </div>
    <p v-else-if="loadedOnce && entries.length === 0" class="meta">まだ翻訳履歴がありません。</p>
    <ul v-else-if="entries.length > 0" class="translate-history-list" :aria-busy="loading">
      <li v-for="h in entries" :key="h.id" class="translate-history-item" :class="{ deleting: deletingSet.has(h.id) }">
        <div v-if="deletingSet.has(h.id)" class="th-deleting">
          <button type="button" class="translate-history-row" disabled aria-disabled="true">
            <span class="th-original">{{ translateSnippet(h.original) }}</span>
            <span class="th-translated">{{ h.translated ? translateSnippet(h.translated) : statusLabel(h.status) }}</span>
            <span class="th-meta">
              <span class="status-chip deleting">削除中</span>
              <span v-if="historyLangPair(h)">{{ historyLangPair(h) }}</span>
              <span>{{ formatDateTime(h.created_at) }}</span>
            </span>
          </button>
        </div>
        <div v-else-if="confirmDeleteId === h.id" class="delete-confirm">
          <p>この会話を削除しますか？メッセージもすべて削除されます。</p>
          <div class="delete-confirm-actions">
            <button class="danger-btn" type="button" @click="emit('confirm-delete', h.id)">本当に削除</button>
            <button class="ghost-btn" type="button" @click="emit('cancel-delete')">キャンセル</button>
          </div>
        </div>
        <template v-else>
          <button type="button" class="translate-history-row" @click="emit('pick', h)">
            <span class="th-original">{{ translateSnippet(h.original) }}</span>
            <span class="th-translated">{{ h.translated ? translateSnippet(h.translated) : statusLabel(h.status) }}</span>
            <span class="th-meta">
              <span v-if="historyLangPair(h)">{{ historyLangPair(h) }}</span>
              <span>{{ formatDateTime(h.created_at) }}</span>
            </span>
          </button>
          <button class="danger-btn" type="button" @click="emit('ask-delete', h)">削除</button>
        </template>
      </li>
    </ul>
  </section>
</template>
