<script setup>
import { computed, ref } from 'vue';
import { ATTACH_MAX_COUNT } from '../lib/attachImage.js';

// 会話の入力欄。通常会話もグループ会話もこれを使う。
// メンション候補 (グループ) は props で受ける小さな追加。
const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  textareaId: { type: String, default: undefined },
  ariaLabel: { type: String, default: undefined },
  maxlength: { type: Number, default: undefined },
  textareaDisabled: { type: Boolean, default: false },
  sending: { type: Boolean, default: false },
  submitDisabled: { type: Boolean, default: false },
  canAttach: { type: Boolean, default: true },
  attachDisabled: { type: Boolean, default: false },
  attachments: { type: Array, default: () => [] },
  attachError: { type: String, default: '' },
  draftLimit: { type: Number, default: 0 },
  showEnterToggle: { type: Boolean, default: false },
  enterSends: { type: Boolean, default: false },
  mentionList: { type: Array, default: () => [] },
  mentionIndex: { type: Number, default: -1 },
});
const emit = defineEmits([
  'update:modelValue', 'submit', 'input', 'click', 'keydown', 'blur', 'paste', 'drop',
  'attach-files', 'remove-attachment', 'mention-pick', 'update:enterSends',
]);

const textarea = ref(null);
const attachInput = ref(null);
defineExpose({ textarea, attachInput });

const draftLength = computed(() => props.modelValue.trim().length);
const draftTooLong = computed(() => props.draftLimit > 0 && draftLength.value > props.draftLimit);
</script>

<template>
  <form class="composer" @submit.prevent="emit('submit')" @dragover.prevent @drop.prevent="emit('drop', $event)">
    <slot name="top"></slot>
    <div v-if="canAttach && attachments.length" class="attach-preview">
      <div
        v-for="a in attachments"
        :key="a.key"
        class="attach-thumb"
        :class="{ uploading: a.uploading, failed: !a.uploading && !!a.error }"
      >
        <video v-if="a.kind === 'video' && a.previewUrl" class="attach-video" :src="a.previewUrl" controls muted playsinline></video>
        <img v-else-if="a.thumb || a.previewUrl" :src="a.thumb || a.previewUrl" :alt="a.name" />
        <span v-if="a.uploading && a.compressing" class="attach-status">圧縮中… {{ a.compressPercent }}%</span>
        <span v-else-if="a.uploading" class="attach-status">送信中…<template v-if="a.progress"> {{ a.progress.done }}/{{ a.progress.total }}</template></span>
        <span v-else-if="a.error" class="attach-status">失敗</span>
        <span v-else-if="!a.thumb && !a.previewUrl" class="attach-status">{{ a.name }}</span>
        <button type="button" class="attach-remove" :aria-label="a.name + ' の添付を取り消す'" :disabled="a.removeDisabled" @click="emit('remove-attachment', a)">×</button>
      </div>
    </div>
    <slot name="notices"></slot>
    <p v-if="attachError" class="error attach-error" role="status">{{ attachError }}</p>
    <div v-if="mentionIndex >= 0 && mentionList.length" class="mention-picker" role="listbox" aria-label="メンション候補">
      <button v-for="(name, i) in mentionList" :key="name" type="button" role="option"
        :aria-selected="i === mentionIndex" :class="{ active: i === mentionIndex }"
        @mousedown.prevent="emit('mention-pick', name)">{{ '@' + name }}</button>
    </div>
    <textarea
      :id="textareaId"
      ref="textarea"
      :value="modelValue"
      rows="2"
      :maxlength="maxlength"
      :placeholder="placeholder"
      :aria-label="ariaLabel"
      :disabled="textareaDisabled"
      @input="emit('update:modelValue', $event.target.value); emit('input', $event)"
      @click="emit('click', $event)"
      @keydown="emit('keydown', $event)"
      @blur="emit('blur', $event)"
      @paste="emit('paste', $event)"
    ></textarea>
    <div class="composer-actions">
      <button
        v-if="canAttach"
        type="button"
        class="ghost-btn attach-btn"
        aria-label="画像や動画を添付"
        title="画像や動画を添付 (4件まで・動画は1本100MBまで)"
        :disabled="attachDisabled || attachments.length >= ATTACH_MAX_COUNT"
        @click="attachInput?.click()"
      ><svg class="attach-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg></button>
      <input
        ref="attachInput"
        type="file"
        class="attach-input"
        accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
        multiple
        tabindex="-1"
        aria-label="添付（画像・動画）"
        @change="emit('attach-files', $event)"
      />
      <label v-if="showEnterToggle" class="enter-toggle" title="オンのとき Enter で送信、Shift+Enter で改行。オフにすると Enter で改行、Ctrl/⌘+Enter で送信。">
        <input type="checkbox" :checked="enterSends" @change="emit('update:enterSends', $event.target.checked)" />
        <span>Enterで送信</span>
      </label>
      <span v-if="showEnterToggle" class="enter-hint">{{ enterSends ? 'Shift+Enterで改行' : 'Ctrl/⌘+Enterで送信' }}</span>
      <span v-if="draftLimit > 0 && draftLength > 0" class="draft-count" :class="{ over: draftTooLong }" role="status">{{ draftLength.toLocaleString('ja-JP') }} / {{ draftLimit.toLocaleString('ja-JP') }}<template v-if="draftTooLong">(超過。分けて送ってください)</template></span>
      <button class="primary-btn" type="submit" :disabled="submitDisabled">{{ sending ? '送信中…' : '送信' }}</button>
    </div>
  </form>
</template>
