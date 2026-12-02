// URL ⇄ 画面・選択状態 の純粋関数。スレッド毎URL ( /ai/<id> ) と、
// 画面・選択状態のクエリ化のため。
//
// パスの土台 (base) は Vite の import.meta.env.BASE_URL で、本番は
// "/ai/"、ステージングは "/ai/staging/"。ここでは引数で受け取り、
// DOM や History には触らない (App.vue 側が読み書きを担う)。
//
// 深リンクの受け口は既設の spa-github-pages 方式: 存在しないパスは
// public/404.html が "/ai/?/<パス>" へ畳み、index.html 冒頭の
// スクリプトが元のパスへ復元する。アプリが起動した時点で
// location.pathname は "/ai/<id>" の形に戻っている前提でよい
// (元のクエリも "?<パス>?<元のクエリ>" の形で復元される)。
//
// クエリの割り当て:
//   v     画面: translate (翻訳) | list (一覧) | new (新しい会話)。
//         会話を開いているときはパスが画面を表すので付けない。
//         パラメータ無しの /ai/ は翻訳画面として扱う。
//   e     エンジン: claude | groq (コード内は 'Muse' / 'groq')。
//         新規会話・会話・翻訳の各画面で、その画面のエンジンを指す。
//   m     Groq のモデルID (例 openai/gpt-oss-20b)。エンジンが
//         Groq のときだけ付く。URL が端末の好みより優先される。
//   from  翻訳の原文言語: auto | ja | en | zh (翻訳画面だけ)
//   to    翻訳の訳先言語: ja | en | zh (翻訳画面だけ)

import { GROQ_MODELS, normalizeGroqModel } from './model.js';
import { TRANSLATE_LANGS, TRANSLATE_SOURCE_AUTO } from './translate.js';

// 会話IDとして許す1セグメント。ai-gas のIDはUUIDだが、形式には
// 縛られず英数字・ハイフン・アンダースコアのみを許す (テストの
// ダミーIDでもそのまま動くように)。
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function isThreadId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

// base を "/ai/" の形 (先頭・末尾ともスラッシュ) へそろえる。
export function normalizeBase(base) {
  let b = typeof base === 'string' && base ? base : '/';
  if (!b.startsWith('/')) b = `/${b}`;
  if (!b.endsWith('/')) b = `${b}/`;
  return b;
}

// 一覧のパス。
export function listPath(base) {
  return normalizeBase(base);
}

// 会話のパス。不正なIDなら一覧のパスを返す。
export function threadPath(id, base) {
  const b = normalizeBase(base);
  return isThreadId(id) ? `${b}${id}` : b;
}

// パスから会話IDを取り出す。base 配下の1セグメントだけが対象で、
// 一覧 (base そのもの)・複数セグメント・使えない文字を含むパスは
// 「IDなし」として null を返す。
export function threadIdFromPath(pathname, base) {
  if (typeof pathname !== 'string') return null;
  const b = normalizeBase(base);
  if (!pathname.startsWith(b)) return null;
  let rest = pathname.slice(b.length);
  if (rest.endsWith('/')) rest = rest.slice(0, -1);
  if (!rest || rest.includes('/')) return null;
  return isThreadId(rest) ? rest : null;
}

// ---- クエリ (画面・選択状態) ----

// ?v= で表す画面。会話 (パスが表す) はここには無い。
export const ROUTE_VIEWS = ['translate', 'list', 'new'];

export function parseViewParam(value) {
  return ROUTE_VIEWS.includes(value) ? value : null;
}

// エンジンの表記変換。コード内は 'Muse' / 'groq'、URL では
// 小文字の 'claude' / 'groq' にそろえる。
export function engineToParam(engine) {
  return engine === 'groq' ? 'groq' : 'claude';
}

export function parseEngineParam(value) {
  if (value === 'groq') return 'groq';
  if (value === 'claude') return 'Muse';
  return null;
}

// Groq モデルの URL 値。許可リスト外は null (呼び出し側が端末の
// 好み・既定値で補う)。
export function parseModelParam(value) {
  return GROQ_MODELS.some((m) => m.value === value) ? value : null;
}

// 翻訳の原文言語の URL 値。'auto' (自動検出) も有効な値。
export function parseFromParam(value) {
  if (value === TRANSLATE_SOURCE_AUTO) return value;
  return TRANSLATE_LANGS.some((l) => l.value === value) ? value : null;
}

// 翻訳の訳先言語の URL 値。'auto' は訳先には無いので不正値扱い。
export function parseToParam(value) {
  return TRANSLATE_LANGS.some((l) => l.value === value) ? value : null;
}

// クエリ (location.search の文字列か URLSearchParams) から画面と
// 選択状態を読み取る。無い・読めない項目は null で返し、既定値への
// 倒し方は呼び出し側 (画面ごとの既定・端末の好み) に任せる。
export function parseRouteQuery(search) {
  let params;
  try {
    params = search instanceof URLSearchParams ? search : new URLSearchParams(search || '');
  } catch {
    params = new URLSearchParams();
  }
  return {
    view: parseViewParam(params.get('v')),
    engine: parseEngineParam(params.get('e')),
    model: parseModelParam(params.get('m')),
    from: parseFromParam(params.get('from')),
    to: parseToParam(params.get('to')),
  };
}

// 現在の画面・選択状態から URL (パス + クエリ) を組み立てる。
// 会話 (threadId あり) はパスが画面を表すので v は付けない。
// エンジンは対象画面 (翻訳・新規会話・会話) では常に付け、
// モデルはエンジンが Groq のときだけ付ける。from / to は
// 翻訳画面だけ。値が無い・読めない選択は既定値に倒す。
export function buildRouteUrl({
  base,
  threadId = null,
  view = null,
  engine = null,
  model = null,
  from = null,
  to = null,
} = {}) {
  const params = new URLSearchParams();
  const putEngine = () => {
    const e = engineToParam(engine);
    params.set('e', e);
    if (e === 'groq') params.set('m', normalizeGroqModel(model));
  };
  if (threadId) {
    putEngine();
    return `${threadPath(threadId, base)}?${params.toString()}`;
  }
  const v = ROUTE_VIEWS.includes(view) ? view : 'translate';
  params.set('v', v);
  if (v === 'translate' || v === 'new') putEngine();
  if (v === 'translate') {
    params.set('from', parseFromParam(from) || TRANSLATE_SOURCE_AUTO);
    params.set('to', parseToParam(to) || 'en');
  }
  return `${listPath(base)}?${params.toString()}`;
}
