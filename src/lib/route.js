// URL ⇄ 画面・選択状態 の純粋関数。画面と選択状態は可能な限り
// パス ( / 区切り) で表す。
//
// パスの土台 (base) は Vite の import.meta.env.BASE_URL で、本番は
// "/ai/"、ステージングは "/ai/staging/"。ここでは引数で受け取り、
// DOM や History には触らない (App.vue 側が読み書きを担う)。
//
// パスの割り当て (base 配下):
//   translate/<from>-<to>[/<engine>[/<modelKey>]]
//         翻訳画面。from は原文言語 (auto | ja | en | zh)、to は
//         訳先言語 (ja | en | zh)。言語対を省いた translate だけ
//         でもよい (その場合は既定に倒す)。
//   groups[/<グループID>]  旧グループ画面のURL。依頼へ寄せる互換用
//         (一覧相当の新しい依頼 / <ID>/group へ読み替える)。
//   new[/<engine>[/<modelKey>]]
//         新しい会話。例: new/groq/20b、new/muse。
//   <会話ID>[/<engine>[/<modelKey>]]
//         会話 (従来の深リンク /ai/<id> を維持。RSS やメール内の
//         既存リンクを壊さない)。
//   (空)  翻訳画面の既定状態として扱う。
//
// 一時アクセスリンクはパスではなくハッシュ断片 (#share=<token>)
// で表す (他アプリのマジックリンクと統一)。読み取りは
// parseShareTokenHash が担い、交換後は App.vue が replaceState
// でハッシュを消す。share セグメント自体も会話IDと衝突しない
// よう予約語に含める。
//
// <engine> は muse | groq | instinct | muse-slack | duet、<modelKey> は Groq モデルの短縮キー
// (model.js の groqModelToKey / groqModelFromKey)。モデルは
// エンジンが groq のときだけ付く。
//
// 深リンクの受け口は既設の spa-github-pages 方式: 存在しないパスは
// public/404.html が "/ai/?/<パス>" へ畳み、index.html 冒頭の
// スクリプトが元のパスへ復元する。アプリが起動した時点で
// location.pathname は元のパスに戻っている前提でよい。
//
// 互換: PR #21 のクエリ形式 (?v= / ?e= / ?m= / ?from= / ?to=) は
// parseRouteQuery で読み取り専用に残す。App.vue 側がパスで画面が
// 決まらない場合にクエリを拾い、直後にパス形式へ置き換える。

import { GROQ_MODELS, groqModelToKey, groqModelFromKey } from './model.js';
import { TRANSLATE_LANGS, TRANSLATE_SOURCE_AUTO } from './translate.js';

// 会話IDとして許す1セグメント。ai-gas のIDはUUIDだが、形式には
// 縛られず英数字・ハイフン・アンダースコアのみを許す (テストの
// ダミーIDでもそのまま動くように)。
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

// 画面を表す予約語。これらは会話IDとしては扱わない。
// 'list' は廃止した画面名。会話IDとして扱わないよう予約語に残す。
const RESERVED_SEGMENTS = ['translate', 'list', 'new', 'share', 'groups'];

export function isThreadId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id) && !RESERVED_SEGMENTS.includes(id);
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

// 会話のパス (エンジン状態なし)。不正なIDなら一覧のパスを返す。
export function threadPath(id, base) {
  const b = normalizeBase(base);
  return isThreadId(id) ? `${b}${id}` : b;
}

// パスから会話IDを取り出す。会話ルートの先頭セグメントだけが
// 対象で、それ以外 (各画面・複数セグメントの不正な形) は null。
export function threadIdFromPath(pathname, base) {
  return parseRoutePath(pathname, base).threadId;
}

// ---- 選択状態の表記変換 ----

// エンジンの表記変換表 (ここ1箇所でだけ変換する)。コード内・
// ai-gas の engine 値は 'Muse' / 'groq' で、URL では 'muse' /
// 'groq' と書く。旧表記 'claude' は読み取りだけ受理し (パス・
// 旧クエリ共通)、書き出しは常に 'muse' にそろえる。開いた URL
// に旧表記が残っていれば、App.vue の syncUrl が表示直後に
// 'muse' のパスへ replaceState で置き換える。
const ENGINE_TO_URL_SEGMENT = { Muse: 'muse', groq: 'groq', instinct: 'instinct', 'muse-slack': 'muse-slack', duet: 'duet', group: 'group' };
const ENGINE_FROM_URL_SEGMENT = { muse: 'Muse', groq: 'groq', instinct: 'instinct', 'muse-slack': 'muse-slack', duet: 'duet', group: 'group', claude: 'Muse' };

export function engineToParam(engine) {
  return ENGINE_TO_URL_SEGMENT[engine] || 'muse';
}

export function parseEngineParam(value) {
  return ENGINE_FROM_URL_SEGMENT[value] || null;
}

// Groq モデルの URL 値 (旧クエリ形式 ?m= 用)。許可リスト外は null
// (呼び出し側が端末の好み・既定値で補う)。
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

// ---- パス形式 ----

// ?v= で表していた画面。会話 (パスが表す) はここには無い。
export const ROUTE_VIEWS = ['translate', 'new'];

export function parseViewParam(value) {
  return ROUTE_VIEWS.includes(value) ? value : null;
}

const EMPTY_ROUTE = Object.freeze({
  view: null, threadId: null, engine: null, model: null, from: null, to: null,
});

// エンジン部のセグメント列 ([muse] / [groq] / [groq, modelKey])
// を読み取る。空なら「指定なし」、形が合わなければ null (不正)。
function parseEngineSegments(segs) {
  if (segs.length === 0) return { engine: null, model: null };
  const engine = parseEngineParam(segs[0]);
  if (!engine) return null;
  if (engine !== 'groq') {
    return segs.length === 1 ? { engine, model: null } : null;
  }
  if (segs.length === 1) return { engine, model: null };
  if (segs.length === 2) return { engine, model: groqModelFromKey(segs[1]) };
  return null;
}

// パス (location.pathname) から画面と選択状態を読み取る。無い・
// 読めない項目は null で返し、既定値への倒し方は呼び出し側
// (画面ごとの既定・端末の好み) に任せる。
export function parseRoutePath(pathname, base) {
  if (typeof pathname !== 'string') return { ...EMPTY_ROUTE };
  const b = normalizeBase(base);
  if (!pathname.startsWith(b)) return { ...EMPTY_ROUTE };
  let rest = pathname.slice(b.length);
  if (rest.endsWith('/')) rest = rest.slice(0, -1);
  if (!rest) return { ...EMPTY_ROUTE };
  const segs = rest.split('/');
  const head = segs[0];
  const tail = segs.slice(1);

  if (head === 'groups') {
    if (tail.length === 0) return { ...EMPTY_ROUTE, view: 'groups' };
    if (tail.length === 1 && ID_PATTERN.test(tail[0])) {
      return { ...EMPTY_ROUTE, view: 'groups', groupId: tail[0] };
    }
    return { ...EMPTY_ROUTE };
  }
  if (head === 'new') {
    const eng = parseEngineSegments(tail);
    return eng ? { ...EMPTY_ROUTE, view: 'new', ...eng } : { ...EMPTY_ROUTE };
  }
  if (head === 'translate') {
    let from = null;
    let to = null;
    let restSegs = tail;
    if (tail.length > 0 && tail[0].includes('-')) {
      const [f, t] = tail[0].split('-');
      from = parseFromParam(f);
      to = parseToParam(t);
      if (!from || !to) {
        from = null;
        to = null;
      }
      restSegs = tail.slice(1);
    }
    const eng = parseEngineSegments(restSegs);
    return eng ? { ...EMPTY_ROUTE, view: 'translate', from, to, ...eng, engine: eng.engine === 'duet' || eng.engine === 'group' ? null : eng.engine } : { ...EMPTY_ROUTE };
  }
  if (isThreadId(head)) {
    const eng = parseEngineSegments(tail);
    return eng ? { ...EMPTY_ROUTE, threadId: head, ...eng } : { ...EMPTY_ROUTE };
  }
  return { ...EMPTY_ROUTE };
}

// エンジン部のセグメント列を組み立てる。モデルは Groq のとき
// だけ短縮キーで付ける。
function engineSegments(engine, model) {
  const e = engineToParam(engine);
  return e === 'groq' ? ['groq', groqModelToKey(model)] : [e];
}

// 現在の画面・選択状態から URL (パス) を組み立てる。値が無い・
// 読めない選択は既定値に倒す。
export function buildRouteUrl({
  base,
  threadId = null,
  groupId = null,
  view = null,
  engine = null,
  model = null,
  from = null,
  to = null,
} = {}) {
  const b = normalizeBase(base);
  if (view === 'groups') {
    // 旧URLの組み立てはしない。グループは依頼の一種として表す。
    return typeof groupId === 'string' && ID_PATTERN.test(groupId)
      ? `${b}${groupId}/group` : `${b}new/group`;
  }
  if (threadId) {
    return `${threadPath(threadId, base)}${engineSegments(engine, model).map((s) => `/${s}`).join('')}`;
  }
  const v = ROUTE_VIEWS.includes(view) ? view : 'translate';
  if (v === 'new') return `${b}new/${engineSegments(engine, model).join('/')}`;
  const pair = `${parseFromParam(from) || TRANSLATE_SOURCE_AUTO}-${parseToParam(to) || 'en'}`;
  return `${b}translate/${pair}/${engineSegments(engine === 'duet' || engine === 'group' ? 'groq' : engine, model).join('/')}`;
}

// 一時アクセスリンクのハッシュ断片 (#share=<token>) から token
// を読み取る。share が無ければ null、あるが空・読めない場合は
// 空文字 (呼び出し側が無効なリンクとして扱う)。token 中の '+'
// を空白に変えないよう URLSearchParams は使わず、区切りだけを
// 見て decodeURIComponent する。
export function parseShareTokenHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#')) return null;
  const part = hash.slice(1).split('&')
    .find((p) => p === 'share' || p.startsWith('share='));
  if (!part) return null;
  const value = part.startsWith('share=') ? part.slice('share='.length) : '';
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

// ---- 旧クエリ形式 (PR #21、読み取り専用の互換) ----

// クエリ (location.search の文字列か URLSearchParams) から画面と
// 選択状態を読み取る。パス形式への移行用で、新規にクエリ形式の
// URL を作ることはしない。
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
