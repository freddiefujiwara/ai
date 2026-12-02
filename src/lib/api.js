// muse-gas の /exec JSON API へのラッパー。
// GAS の Web App はカスタムヘッダー付きのリクエストで CORS プリフライトが
// 通らないため、reader と同じく Content-Type: text/plain で JSON 文字列を
// 送る (サーバー側は postData.contents を JSON.parse する)。
import { API_URL } from '../config.js';
import { withRetry } from './retry.js';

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

// 新しい依頼を送る。-> { ok, id, status, engine }
// engine は 'Muse' (メール橋・非同期) か 'groq' (即時応答)。省略時は
// サーバー側の既定 (Muse) になるので、groq のときだけ送る。
// opts.model は Groq のモデル指定 (許可リスト内のみサーバーが採用し、
// それ以外はサーバー側の既定に倒れる)。groq の ask のときだけ送る。
export function ask(sessionToken, prompt, engine, opts = {}) {
  const { model, ...rest } = opts || {};
  const body = { action: 'ask', sessionToken, prompt };
  if (engine === 'groq') {
    body.engine = 'groq';
    if (model) body.model = model;
  }
  return postJson(body, rest);
}

// 同じ会話に続きを送る。-> { ok, id, status: 'pending', round }
// opts.model は Groq 会話の続きでのモデル指定。呼び出し側が Groq
// 会話のときだけ渡す (サーバーも Groq 経路でのみ使う)。
export function answer(sessionToken, id, text, opts = {}) {
  const { model, ...rest } = opts || {};
  const body = { action: 'answer', sessionToken, id, text };
  if (model) body.model = model;
  return postJson(body, rest);
}

// 会話に名前を付ける (空文字でクリア)。-> { ok, id, title }
export function rename(sessionToken, id, title, opts) {
  return postJson({ action: 'rename', sessionToken, id, title }, opts);
}

// 会話を削除する (シートからの削除のみ)。-> { ok, id }
export function deleteRequest(sessionToken, id, opts) {
  return postJson({ action: 'delete', sessionToken, id }, opts);
}

// 会話の状態とメッセージ一覧。-> { ok, id, status, round, messages }
export function result(sessionToken, id, opts) {
  return getJson({ action: 'result', sessionToken, id }, opts);
}

// 会話の一覧 (新しい順)。-> { ok, requests: [{id, status, round, ...}] }
export function listRequests(sessionToken, opts) {
  return getJson({ action: 'list', sessionToken }, opts);
}
