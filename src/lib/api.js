// muse-gas の /exec JSON API へのラッパー。
// GAS の Web App はカスタムヘッダー付きのリクエストで CORS プリフライトが
// 通らないため、reader と同じく Content-Type: text/plain で JSON 文字列を
// 送る (サーバー側は postData.contents を JSON.parse する)。
import { API_URL } from '../config.js';
import { withRetry } from './retry.js';
import { sliceVideo, readVideoChunk } from './attachVideo.js';

function isRetryable(err) {
  if (err instanceof TypeError) return true;
  return /^HTTP 5\d\d$/.test(String((err && err.message) || ''));
}

async function requestJson(url, init, { fetcher = fetch, retries = 1, retryDelayMs = 900, timeoutMs = 30000 } = {}) {
  return withRetry(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetcher(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) throw new Error('unauthorized');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || data.ok !== true) {
      throw new Error((data && data.error) || 'api_error');
    }
    return data;
  }, { retries, retryDelayMs, isRetryable });
}

export async function postJson(body, { apiUrl = API_URL, ...opts } = {}) {
  if (!apiUrl) throw new Error('api_not_configured');
  return requestJson(apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
  }, opts);
}

export async function getJson(params, { apiUrl = API_URL, ...opts } = {}) {
  if (!apiUrl) throw new Error('api_not_configured');
  const qs = new URLSearchParams(params).toString();
  return requestJson(`${apiUrl}?${qs}`, { method: 'GET' }, opts);
}

// Google IDトークンをセッションに交換する。
// -> { ok, sessionToken, expiresAt }
export function exchangeSession(idToken, opts) {
  return postJson({ action: 'exchange_session', idToken }, opts);
}

// 一時アクセスリンクの token をセッションに交換する。
// -> { ok, sessionToken, expiresAt }
export function shareLogin(shareToken, opts) {
  return postJson({ action: 'shareLogin', shareToken }, opts);
}

// 一時アクセスリンクを発行する (通常セッション必須)。
// -> { ok, shareToken, expiresAt }
// 再発行すると以前のリンクはサーバー側で無効になる。
export function issueShareLink(sessionToken, opts) {
  return postJson({ action: 'issueShareLink', sessionToken }, opts);
}

// 画像を添付用にアップロードする。-> { ok, attachment: {name, url, fileId} }
// ファイルは Drive の API/ai フォルダに保存され、受信画像と同じ
// 保持ルール (会話の削除・30日パージ・未参照のまま6時間の孤児掃除)
// で消える。送るときは ask/answer に fileId だけを渡す。
export function uploadImage(sessionToken, image, opts) {
  const body = {
    action: 'upload',
    sessionToken,
    name: (image && image.name) || 'image',
    contentType: (image && image.contentType) || '',
    dataBase64: (image && image.dataBase64) || '',
  };
  return postJson(body, opts);
}

// スライス送信のタイムアウト。8MiBのスライスでもbase64で約11MBに
// なるので既定より長く取る。最後のスライスはサーバー側で結合
// (Drive resumable upload への中継) が走り、100MBでも数分かかり
// うるため、さらに長い VIDEO_FINAL_CHUNK_TIMEOUT_MS を使う
// (120秒では結合の途中で切れて「失敗」表示になる事故があった)。
export const VIDEO_CHUNK_TIMEOUT_MS = 120000;
export const VIDEO_FINAL_CHUNK_TIMEOUT_MS = 300000;

// 動画の1スライスを送る (action: upload_chunk)。-> 途中は
// { ok, received, total }、最後のスライスは upload と同じ
// { ok, attachment: {name, url, fileId, contentType} }。
export function uploadVideoChunk(sessionToken, chunk, opts) {
  const body = {
    action: 'upload_chunk',
    sessionToken,
    uploadId: (chunk && chunk.uploadId) || '',
    index: (chunk && chunk.index) ?? 0,
    total: (chunk && chunk.total) ?? 1,
    name: (chunk && chunk.name) || 'video',
    contentType: (chunk && chunk.contentType) || '',
    dataBase64: (chunk && chunk.dataBase64) || '',
  };
  return postJson(body, { timeoutMs: VIDEO_CHUNK_TIMEOUT_MS, ...opts });
}

// 動画を分割してアップロードする。1回のPOSTがGASの受信上限
// (実測で約50MB) を超えないよう 8MiB ずつに切って順に送り、
// サーバー側で1本に結合してもらう。-> upload と同じ最終応答。
// opts.onProgress(done, total) で進捗を報告する。
export async function uploadVideo(sessionToken, file, opts = {}) {
  const { onProgress, ...rest } = opts || {};
  const chunks = sliceVideo(file);
  const uploadId = (globalThis.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const name = String((file && file.name) || 'video');
  const contentType = String((file && file.type) || '').toLowerCase();
  let last = null;
  for (let i = 0; i < chunks.length; i += 1) {
    const dataBase64 = await readVideoChunk(chunks[i]);
    // 最後のスライスだけサーバー側の結合が入るのでタイムアウトを延ばす。
    const timeoutMs = i === chunks.length - 1
      ? VIDEO_FINAL_CHUNK_TIMEOUT_MS
      : VIDEO_CHUNK_TIMEOUT_MS;
    last = await uploadVideoChunk(sessionToken, {
      uploadId, index: i, total: chunks.length, name, contentType, dataBase64,
    }, { timeoutMs, ...rest });
    if (onProgress) onProgress(i + 1, chunks.length);
  }
  return last;
}

// 新しい依頼を送る。-> { ok, id, status, engine }
// engine は 'Muse' (メール橋・非同期) / 'groq' (即時応答) /
// 'instinct' (Slack 経由・非同期) / 'muse-slack' (Muse への
// Slack 経由・非同期)。省略時はサーバー側の既定
// (Muse) になるので、Muse 以外のときだけ送る。
// opts.model は Groq のモデル指定 (許可リスト内のみサーバーが採用し、
// それ以外はサーバー側の既定に倒れる)。groq の ask のときだけ送る。
// opts.kind は会話の種別 ('translate' 等)。サーバーが種別を保存する
// 版でのみ意味を持ち、旧バックエンドは無視する (後方互換)。翻訳の
// 依頼では呼び出し側が 'translate' を渡し、通常の会話では渡さない。
export function ask(sessionToken, prompt, engine, opts = {}) {
  const { model, kind, attachments, ...rest } = opts || {};
  const body = { action: 'ask', sessionToken, prompt };
  if (engine === 'groq' || engine === 'instinct' || engine === 'muse-slack' || engine === 'duet') {
    body.engine = engine;
    if (engine === 'groq' && model) body.model = model;
  }
  if (kind) body.kind = kind;
  if (attachments && attachments.length) body.attachments = attachments;
  return postJson(body, rest);
}

// 同じ会話に続きを送る。-> { ok, id, status: 'pending', round }
// opts.model は Groq 会話の続きでのモデル指定。呼び出し側が Groq
// 会話のときだけ渡す (サーバーも Groq 経路でのみ使う)。
export function answer(sessionToken, id, text, opts = {}) {
  const { model, engine, attachments, ...rest } = opts || {};
  const body = { action: 'answer', sessionToken, id, text };
  if (engine === 'duet') body.engine = engine;
  if (model) body.model = model;
  if (attachments && attachments.length) body.attachments = attachments;
  return postJson(body, rest);
}

// 会話に名前を付ける (空文字でクリア)。-> { ok, id, title }
export function rename(sessionToken, id, title, opts) {
  return postJson({ action: 'rename', sessionToken, id, title }, opts);
}

// 会話を開いた (既読にした) ことを記録する。RSS は未読の Instinct の
// 返信だけを出す。-> { ok, id, read_at }
export function markRead(sessionToken, id, opts) {
  return postJson({ action: 'mark_read', sessionToken, id }, opts);
}

// 会話を削除する (シートからの削除のみ)。-> { ok, id }
export function deleteRequest(sessionToken, id, opts) {
  return postJson({ action: 'delete', sessionToken, id }, opts);
}

// 種別ごとの一括削除 (サーバー側で該当種別の全会話を消す)。
// -> { ok, kind, deleted }
// 一覧の応答は種別ごと最新20件までなので、1件ずつの「全削除」では
// 21件目以降がサーバーに残り、次回読み込みで復活してしまう。
// ai-gas の delete_all アクションが必要 (未対応の旧バックエンドでは
// 'unknown action' で失敗するので、呼び側は従来の1件ずつ削除に
// フォールバックする)。
export function deleteAllRequests(sessionToken, kind, opts) {
  return postJson({ action: 'delete_all', sessionToken, kind }, opts);
}

// 会話の状態とメッセージ一覧。-> { ok, id, status, round, messages }
// opts.collect=false は「Slack の返信取り込みを待たずに保存済みの
// 内容だけ返す」速い読み出し (開いた直後の表示用)。旧バックエンドは
// collect を無視して従来どおり取り込むので、そのまま使える。
export function result(sessionToken, id, opts = {}) {
  const { collect, ...rest } = opts || {};
  const params = { action: 'result', sessionToken, id };
  if (collect === false) params.collect = '0';
  return getJson(params, rest);
}

// 会話の一覧 (新しい順)。-> { ok, requests: [{id, status, round, ...}] }
// opts.kind を渡すと種別で絞る (例: 'translate')。新バックエンドは
// メッセージ本文の検索。-> { ok, requests: [{ id, ..., matches, snippet }] }
// (ai-gas が未対応の間は unknown action で失敗する。呼び側は無視する)
export function searchRequests(sessionToken, q, opts) {
  return getJson({ action: 'search', sessionToken, q }, opts);
}

// 未指定では通常の会話 (chat) だけを返し、種別指定ではその種別だけを
// 返す。旧バックエンドは kind を無視して従来どおり全件を返す。
export function listRequests(sessionToken, opts = {}) {
  const { kind, ...rest } = opts || {};
  const params = { action: 'list', sessionToken };
  if (kind) params.kind = kind;
  return getJson(params, rest);
}
