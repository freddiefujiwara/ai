// Groq のモデル選択 (端末ローカルの好み)。ai-gas 側の許可リスト
// (GROQ_ALLOWED_MODELS) と対応する。サーバーは許可外の値を黙って
// 既定 (GROQ_MODEL プロパティ / 組み込み既定) に倒すので、ここでの
// 正規化は表示と送信の体裁を整えるためのもの。エンジンの好み
// (engine.js) と同じく、キーは本番・ステージング共通にする。
export const GROQ_MODELS = [
  { value: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B' },
  { value: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B（高速）' },
  { value: 'qwen/qwen3.8-27b', label: 'Qwen3.8 27B（プレビュー）' },
];

export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
export const GROQ_MODEL_PREF_KEY = 'ai:groq-model:v1';

// URL のパスで使う短縮キーとの対応 (route.js が使う)。モデルIDは
// スラッシュを含みパスにそのまま置けないため、短いキーで表す。
// 未知のキーは null (呼び出し側が既定に倒す)。
export const GROQ_MODEL_KEYS = [
  { key: '120b', value: 'openai/gpt-oss-120b' },
  { key: '20b', value: 'openai/gpt-oss-20b' },
  { key: 'qwen', value: 'qwen/qwen3.8-27b' },
];

export function groqModelToKey(value) {
  const hit = GROQ_MODEL_KEYS.find((k) => k.value === normalizeGroqModel(value));
  /* v8 ignore next -- normalizeGroqModel always returns a known model */
  return hit ? hit.key : '120b';
}

export function groqModelFromKey(key) {
  const hit = GROQ_MODEL_KEYS.find((k) => k.key === key);
  return hit ? hit.value : null;
}

export function normalizeGroqModel(value) {
  return GROQ_MODELS.some((m) => m.value === value) ? value : DEFAULT_GROQ_MODEL;
}

export function loadGroqModelPref(storage = localStorage) {
  try {
    return normalizeGroqModel(storage.getItem(GROQ_MODEL_PREF_KEY));
  } catch {
    return DEFAULT_GROQ_MODEL;
  }
}

export function saveGroqModelPref(model, storage = localStorage) {
  try {
    storage.setItem(GROQ_MODEL_PREF_KEY, normalizeGroqModel(model));
  } catch {
    // 保存できなくても、その場の選択自体は使える。
  }
}
