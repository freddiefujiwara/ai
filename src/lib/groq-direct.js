// groq-direct.js — ブラウザから Groq を直接使うための自己完結モジュール。
// 他アプリへはこのファイルをコピーすれば使える (staging-banner.js と
// 同じ「全アプリ同一ファイル」運用を想定)。import は持たず、状態は
// クライアントのクロージャ内 (メモリ) だけに置く。
//
// 使い方:
//   const client = createGroqDirectClient({ apiUrl, sessionToken, app: 'ai' });
//   const answer = await client.chat({ model, messages }); // 失敗時は例外
//   const saved = await client.register({ model, prompt, answer }); // { id, ... }
//
// 役割分担:
// - 鍵 (Groq APIキー) は ai-gas の action:'groqKey' でセッション認証の
//   うえで受け取り、メモリ内だけに保持する (ストレージには保存しない)。
// - chat は鍵取得 → Groq の chat completions の直接呼び出しを行い、
//   回答文 (文字列) を返す。鍵が取れない・呼び出しが失敗したら例外に
//   するので、呼び出し側は従来フローへフォールバックできる。
// - register は結果を ai-gas に登録する (action:'register')。
//   id があればその会話への追記、無ければ新規会話として作成される。
//   app は呼び出し元アプリの識別子 (ai-gas 側の振り分け用)。

export const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';

// groqKey の応答からキーを取り出す。応答の項目名の揺れを吸収する。
export function extractGroqKey(data) {
  if (!data || typeof data !== 'object') return null;
  for (const name of ['apiKey', 'key', 'groqApiKey']) {
    if (typeof data[name] === 'string' && data[name]) return data[name];
  }
  return null;
}

// ai-gas の /exec への POST (GAS の CORS の流儀で Content-Type:
// text/plain で JSON 文字列を送る)。ok:false は例外にする。
async function postToGas(apiUrl, body, fetcher) {
  const res = await fetcher(apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
  });
  if (res.status === 401) throw new Error('unauthorized');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data || data.ok !== true) {
    throw new Error((data && data.error) || 'api_error');
  }
  return data;
}

export function createGroqDirectClient({ apiUrl, sessionToken, app, fetcher = fetch } = {}) {
  // 鍵はこのクロージャ内 (メモリ) だけに保持し、取得は1回だけ。
  // 失敗したら次回に取り直せるよう、Promise の置き場は毎回空ける。
  let apiKey = null;
  let keyPromise = null;

  async function ensureKey() {
    if (apiKey) return apiKey;
    if (!keyPromise) {
      keyPromise = (async () => {
        try {
          const data = await postToGas(apiUrl, { action: 'groqKey', sessionToken }, fetcher);
          const key = extractGroqKey(data);
          if (!key) throw new Error('groq_key_unavailable');
          apiKey = key;
          return key;
        } finally {
          keyPromise = null;
        }
      })();
    }
    return keyPromise;
  }

  function resetKey() {
    apiKey = null;
    keyPromise = null;
  }

  // Groq の chat completions を直接呼び、回答文 (文字列) を返す。
  // messages は OpenAI 形式 ([{role, content}]) で渡す。
  async function chat({ model, messages } = {}) {
    const key = await ensureKey();
    let res;
    try {
      res = await fetcher(GROQ_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, messages }),
      });
    } catch (e) {
      resetKey();
      throw e;
    }
    if (!res.ok) {
      resetKey();
      throw new Error(`groq HTTP ${res.status}`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content) throw new Error('groq empty response');
    return content;
  }

  // 直接呼び出しの結果を ai-gas に登録する。-> { ok, id, status }
  // kind は会話の種別 ('translate' 等)。渡したときだけ body に載せる
  // (サーバーが種別を保存する版でのみ意味を持ち、旧版は無視する)。
  async function register({ id, model, prompt, answer, kind } = {}) {
    const body = { action: 'register', sessionToken, app, engine: 'groq', prompt, answer };
    if (id) body.id = id;
    if (model) body.model = model;
    if (kind) body.kind = kind;
    return postToGas(apiUrl, body, fetcher);
  }

  return { chat, register, ensureKey, resetKey };
}
