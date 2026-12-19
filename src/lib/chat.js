// 会話まわりの純粋な整形・判定。API や DOM には触らない。

export const STATUS_LABELS = {
  pending: '返信待ち',
  replied: '返信あり',
  timeout: 'タイムアウト',
};

export function statusLabel(status) {
  return STATUS_LABELS[status] || String(status || '');
}

// 会話のエンジン (ai-gas の engine 列)。'groq' / 'instinct' /
// 'muse-slack' / 'duet' 以外はすべて 'Muse' として扱う (engine 列が無い
// 旧データ・旧バックエンド互換)。
export const ENGINE_LABELS = {
  Muse: 'Muse',
  groq: 'Groq',
  instinct: 'Instinct',
  'muse-slack': 'Muse（Slack経由）',
  duet: 'Duet',
  group: 'グループ',
};

export function normalizeEngine(engine) {
  if (engine === 'groq') return 'groq';
  if (engine === 'instinct') return 'instinct';
  if (engine === 'muse-slack') return 'muse-slack';
  if (engine === 'duet') return 'duet';
  if (engine === 'group') return 'group';
  return 'Muse';
}

// Slack 経由でやり取りするエンジン (instinct と Muse（Slack経由）)。
// 返信はスレッド回収で届き、受付の後に本回答が来ることがある。
export function isSlackEngine(engine) {
  return engine === 'instinct' || engine === 'muse-slack' || engine === 'duet';
}

export function engineLabel(engine) {
  return ENGINE_LABELS[normalizeEngine(engine)];
}

// 一覧の並びは API が新しい順で返す前提だが、欠けた項目は落とし、
// id の重複は先勝ちで除く (背景更新で同じ一覧を何度も取り込むため)。
export function normalizeRequests(requests) {
  if (!Array.isArray(requests)) return [];
  const seen = new Set();
  const out = [];
  for (const r of requests) {
    if (!r || typeof r.id !== 'string' || !r.id) continue;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({
      id: r.id,
      engine: normalizeEngine(r.engine),
      status: typeof r.status === 'string' ? r.status : 'pending',
      round: Number(r.round || 1),
      created_at: r.created_at || '',
      last_activity_at: r.last_activity_at || '',
      title: typeof r.title === 'string' ? r.title : '',
      preview: typeof r.preview === 'string' ? r.preview : '',
      // 最新の返信の msg_id (新しいバックエンドだけが返す)。未読の
      // 判定をラウンドではなく返信1通ごとにするために使う。
      last_reply_id: typeof r.last_reply_id === 'string' ? r.last_reply_id : '',
    });
  }
  return out;
}

// メッセージの同一性は (round, direction, at) で見る。ポーリングで
// 取り直した一覧と手元の楽観表示を重ねても二重にならないようにする。
// 手元の楽観表示 (端末の時刻) とサーバーの記録 (サーバーの時刻) は
// at が数ミリ秒〜数秒ずれるため、同じ回・同じ向き・同じ本文なら
// 同じ発言として1つにまとめる (後から来た=サーバー側を残す)。
// メッセージの安定キー。ポーリングで同じ内容を取り直しても変わらず、
// 一覧描画 (:key) と差分の判定にそのまま使える。
export function messageKey(m) {
  return `${Number(m.round || 1)}|${m.direction === 'in' ? 'in' : 'out'}|${m.text}`;
}

// 表示に関わる項目がすべて同じか。添付は URL・名前・動画用の
// fileId/contentType まで見る。
function sameMessage(a, b) {
  if (a.round !== b.round || a.direction !== b.direction || a.text !== b.text || a.at !== b.at) return false;
  const aa = Array.isArray(a.attachments) ? a.attachments : [];
  const bb = Array.isArray(b.attachments) ? b.attachments : [];
  if (aa.length !== bb.length) return false;
  return aa.every((x, i) => x.url === bb[i].url && x.name === bb[i].name
    && x.fileId === bb[i].fileId && x.contentType === bb[i].contentType);
}

// 並べ替え用の時刻 (ミリ秒)。解釈できない値は 0。
function atMs(at) {
  const t = Date.parse(at || '');
  return Number.isNaN(t) ? 0 : t;
}

// 返信の添付 (muse-gas の result が付ける attachments) は
// {name, url} に、あれば fileId・contentType を添えて通す。使える添付が無い場合は
// 空配列を返し、呼び出し側でキー自体を持たせない (添付の無い
// 旧データや送信側メッセージとの後方互換のため)。
export function normalizeAttachments(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const a of list) {
    if (!a || typeof a.url !== 'string' || !a.url) continue;
    const entry = { name: typeof a.name === 'string' ? a.name : '', url: a.url };
    // 動画の描画 (Drive プレーヤー) に使う。動画対応より前の添付は
    // どちらも持たず、画像として扱う。
    if (typeof a.fileId === 'string' && a.fileId) entry.fileId = a.fileId;
    if (typeof a.contentType === 'string' && a.contentType) entry.contentType = a.contentType;
    out.push(entry);
  }
  return out;
}

export function mergeMessages(existing, incoming) {
  const byKey = new Map();
  // 内容の変わらないメッセージは既存のオブジェクトをそのまま返す。
  // ポーリングで同じ一覧を取り直したとき参照が変わらないので、
  // sameMessages での差し替え抑止と描画キャッシュ (App.vue の
  // replyHtmlCache) が効き、変化のないポーリングでは再描画が走らない。
  const previousByKey = new Map();
  for (const m of existing || []) {
    if (!m || typeof m.text !== 'string') continue;
    previousByKey.set(messageKey(m), m);
  }
  for (const m of [...(existing || []), ...(incoming || [])]) {
    if (!m || typeof m.text !== 'string') continue;
    const entry = {
      round: Number(m.round || 1),
      direction: m.direction === 'in' ? 'in' : 'out',
      text: m.text,
      at: m.at || '',
    };
    const attachments = normalizeAttachments(m.attachments);
    if (attachments.length) entry.attachments = attachments;
    const key = messageKey(m);
    const previous = previousByKey.get(key);
    byKey.set(key, previous && sameMessage(previous, entry) ? previous : entry);
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.round !== b.round) return a.round - b.round;
    if (a.direction !== b.direction) return a.direction === 'out' ? -1 : 1;
    const d = atMs(a.at) - atMs(b.at);
    return d !== 0 ? d : String(a.at).localeCompare(String(b.at));
  });
}

// 2つのメッセージ配列が同じ内容か。mergeMessages が変わった項目だけ
// 新しいオブジェクトを作る前提で、参照の比較だけで判定する。変化の
// ないポーリングでは配列を差し替えず、表示の再計算自体を起こさない
// ために使う。
export function sameMessages(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// 会話のタイトルは最初の送信文の1行目 (50字まで)。無ければ日時にする。
export function threadTitle(messages, fallbackDate) {
  const firstOut = (messages || []).find((m) => m.direction === 'out');
  if (firstOut) {
    const line = String(firstOut.text).split('\n')[0].trim();
    if (line) return line.slice(0, 50);
  }
  return fallbackDate ? formatDateTime(fallbackDate) : '会話';
}

// 一覧での表示タイトル: カスタム名 > プレビュー (最初の送信文) > 日時。
// title/preview が無い旧バックエンドの応答でも従来どおり日時に落ちる。
export function displayTitle(request, fallbackDate) {
  const r = request || {};
  const title = typeof r.title === 'string' ? r.title.trim() : '';
  if (title) return title;
  const preview = typeof r.preview === 'string' ? r.preview.trim() : '';
  if (preview) return preview;
  const date = fallbackDate || r.created_at || '';
  return date ? formatDateTime(date) : '会話';
}

export function shouldPoll(status) {
  return status === 'pending';
}

// ISO 文字列を端末ローカルの "2026/11/25 5:47" 形式にする。
// 解釈できない値は空文字。
export function formatDateTime(iso) {
  if (typeof iso !== 'string' || !iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${pad(d.getMinutes())}`;
}
