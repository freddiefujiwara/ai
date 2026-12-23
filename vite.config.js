import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  base: '/ai/',
  test: {
    environment: 'jsdom',
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      reporter: ['text', 'html'],
      include: ['src/**/*.{js,vue}'],
      all: true,
      // presence 方式 (src 全体を対象) への移行中。目標は全て 100 で、
      // ここは現時点で到達済みの水準を下回らないための床 (ratchet)。
      // 残りは主に App.vue / GroupChat.vue の分岐。
      thresholds: { lines: 93, functions: 91, branches: 85, statements: 93 }
    }
  }
});
