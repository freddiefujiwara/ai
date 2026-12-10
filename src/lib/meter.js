// 会話メーター (文脈量・累計コスト・経過時間) の推定と整形。
// 実測値ではない: トークン数は手元のメッセージ本文からの推定で、
// 表示側でも「推定」と分かるようにする。添付 (画像・動画) の分は
// 含まない。コストは単価が分かる Groq だけ有料換算を出し、実際は
// 無料枠利用が前提なので、その旨を表示文に含める。Muse (メール
// 経由) と Instinct は単価が分からないため「—」にする。

import { normalizeEngine } from './chat.js';
import { normalizeGroqModel } from './model.js';

// Groq 公式ドキュメントの文脈上限 (2026-12-10 確認)。3モデルとも
// 131,072。Muse / Instinct は上限が分からないので割合を出さない。
export const GROQ_CONTEXT_LIMIT = 131072;

// Groq の有料単価 (USD / 100万トークン、2026-12-10 時点の公式
// 掲載値)。無料枠で使っているため請求額ではなく換算の目安。
export const GROQ_PRICES = {
  'openai/gpt-oss-120b': { input: 0.33, output: 0.71 },
  'openai/gpt-oss-20b': { input: 0.17, output: 0.36 },
  'qwen/qwen3.8-27b': { input: 0.8, output: 4.0 },
};

export const METER_WARN_RATIO = 0.7;

// 本文からのトークン数推定。日本語・中国語・韓国語はおおむね
// 1文字≒1トークン、英数字はおおむね4文字≒1トークンとして数える
// 粗い近似で、実測とはずれる。
export function estimateTokens(text) {
  if (typeof text !== 'string' || !text) return 0;
  let tokens = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (
      (code >= 0x3040 && code <= 0x30ff) || // ひらがな・カタカナ
      (code >= 0x3400 && code <= 0x9fff) || // 漢字
      (code >= 0xac00 && code <= 0xd7af) || // ハングル
      (code >= 0xff00 && code <= 0xffef) // 全角記号
    ) {
      tokens += 1;
    } else if (code < 0x80) {
      tokens += /[A-Za-z0-9]/.test(ch) ? 0.25 : 0.5;
    } else {
      tokens += 0.5;
    }
  }
  return Math.ceil(tokens);
}

// メッセージ1件分の推定 (役割などの付随分を少し足す)。
function messageTokens(m) {
  return estimateTokens(m && m.text) + 4;
}

export function formatTokenCount(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v < 1000) return String(v);
  const k = v / 1000;
  return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`;
}

export function formatElapsed(startMs, nowMs) {
  if (!startMs || !Number.isFinite(startMs) || !Number.isFinite(nowMs)) return '—';
  const diff = Math.max(0, nowMs - startMs);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '1分未満';
  if (minutes < 60) return `${minutes}分`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}時間${minutes % 60}分`;
  const days = Math.floor(hours / 24);
  return `${days}日${hours % 24}時間`;
}

function formatUsd(v) {
  if (!(v > 0)) return '約$0';
  if (v < 0.001) return '約$0.001未満';
  if (v < 0.01) return `約$${v.toFixed(3)}`;
  return `約$${v.toFixed(2)}`;
}

// messages: [{ direction: 'out'|'in', text, at }]、draft は入力中の文
// (文脈には数えるが、未送信なのでコストには数えない)。
// startedAt: 会話の開始時刻 (ISO文字列)。無ければ最初のメッセージ。
export function buildMeter({ messages = [], draft = '', engine = 'Muse', groqModel, startedAt = '', now = Date.now() } = {}) {
  const eng = normalizeEngine(engine);
  const list = (Array.isArray(messages) ? messages : []).filter((m) => m && typeof m.text === 'string');

  const contextTokens =
    list.reduce((sum, m) => sum + messageTokens(m), 0) +
    (draft ? estimateTokens(draft) + 4 : 0);

  const limit = eng === 'groq' ? GROQ_CONTEXT_LIMIT : null;
  const ratio = limit ? contextTokens / limit : null;
  const warn = ratio !== null && ratio > METER_WARN_RATIO;

  const contextLabel = limit
    ? `文脈 推定${formatTokenCount(contextTokens)}/${formatTokenCount(limit)}（${Math.round(ratio * 100)}%）`
    : `文脈 推定${formatTokenCount(contextTokens)}`;

  // 累計コスト (Groq のみ): 各送信で、それまでの文脈全体が入力に
  // なる前提で積み上げる。返信は出力として数える。
  let costLabel = 'コスト —';
  if (eng === 'groq') {
    const price = GROQ_PRICES[normalizeGroqModel(groqModel)];
    let inputTokens = 0;
    let outputTokens = 0;
    let running = 0;
    for (const m of list) {
      const t = messageTokens(m);
      if (m.direction === 'in') {
        outputTokens += t;
      } else {
        inputTokens += running + t;
      }
      running += t;
    }
    const usd = (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
    costLabel = `コスト 無料枠（換算${formatUsd(usd)}）`;
  }

  const firstAt = list.map((m) => Date.parse(m.at || '')).filter((t) => Number.isFinite(t));
  const startMs = Date.parse(startedAt || '') || (firstAt.length ? Math.min(...firstAt) : NaN);
  const elapsedLabel = `経過 ${formatElapsed(startMs, now)}`;

  return { contextTokens, limit, ratio, warn, contextLabel, costLabel, elapsedLabel };
}
