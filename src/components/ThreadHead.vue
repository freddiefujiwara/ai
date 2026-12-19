<script setup>
// 会話画面のヘッダー。通常会話もグループ会話もこれを使う。
defineProps({
  title: { type: String, default: '' },
  chipLabel: { type: String, default: '' },
  chipClass: { type: String, default: '' },
  statusChip: { type: Object, default: null },
  meter: { type: Object, default: null },
});
</script>

<template>
  <div class="thread-head">
    <span class="thread-title">{{ title }}</span>
    <span v-if="chipLabel" class="engine-chip" :class="chipClass">{{ chipLabel }}</span>
    <span v-if="statusChip" class="status-chip thread-status" :class="statusChip.kind">{{ statusChip.label }}</span>
    <div
      v-if="meter"
      class="thread-meter"
      :class="{ warn: meter.warn }"
      role="status"
      title="トークン数はメッセージ本文からの推定です（添付は含みません）。Groq のコストは無料枠利用のため有料単価での換算です。"
    >
      <span>{{ meter.contextLabel }}</span>
      <span>{{ meter.costLabel }}</span>
      <span>{{ meter.elapsedLabel }}</span>
    </div>
  </div>
</template>
