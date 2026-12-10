// 端末ローカルの会話・未送信キューの保存 (IndexedDB)。
// reader の localDb.js と同じ形: 薄いラッパーに留め、判定は
// 純関数に分けて単体テストで固定する。依存は増やさない。
// v1 は未送信キュー (outbox) を meta ストアに持つ。threads
// ストアはスレッド表示・一覧の永続化 (後続のPR) で使う。
// DB 名はセッションキー (ai:session:v1 / :staging) と同じ環境分け。
import { isStagingBuild } from '../staging-banner.js';
import { mergeMessages } from './chat.js';

export function localDbName(env) {
  return isStagingBuild(env) ? 'ai:db:v1:staging' : 'ai:db:v1';
}

let dbPromise = null;
let openDb = null;

export function openLocalDb(env) {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(localDbName(env), 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('threads')) {
          db.createObjectStore('threads', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        openDb = req.result;
        // 他のページが版を上げようとしたら、塞がずに接続を手放す。
        openDb.onversionchange = () => closeLocalDb();
        resolve(openDb);
      };
      req.onerror = () => reject(req.error || new Error('indexeddb_open_failed'));
    });
  }
  return dbPromise;
}

// 開いている接続を閉じて、次回は開き直すようにする (reader と同じ
// 流儀: bfcache で凍結される前に呼び、接続競合で固まるのを防ぐ)。
export function closeLocalDb() {
  if (openDb) {
    try { openDb.close(); } catch { /* 既に閉じている */ }
    openDb = null;
  }
  dbPromise = null;
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('indexeddb_request_failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('indexeddb_tx_failed'));
    tx.onabort = () => reject(tx.error || new Error('indexeddb_tx_aborted'));
  });
}

export async function getLocalMeta(key, env) {
  const db = await openLocalDb(env);
  const record = await requestToPromise(
    db.transaction('meta', 'readonly').objectStore('meta').get(key)
  );
  return record ? record.value : undefined;
}

export async function setLocalMeta(key, value, env) {
  const db = await openLocalDb(env);
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ key, value });
  await txDone(tx);
}

// ---- 未送信キュー (outbox) ----
// reader の既読同期 outbox と同じく meta ストアの1キーに配列で持つ。
// 送信は利用者の操作ペースなので件数はごく少数で、配列の
// 読み直し→畳み込み→書き戻しで十分。

export const OUTBOX_KEY = 'outboxV1';
// 自動再送の上限。この回数だけ失敗したら「送信失敗」として画面に出し、
// あとは手動の再送に任せる。
export const OUTBOX_MAX_ATTEMPTS = 5;

// 仮ID: 新規会話の送信をサーバー応答前に画面へ出すための端末側ID。
// サーバーのIDが返ったら completeOutboxJob が本物へ付け替える。
export function isTempId(id) {
  return typeof id === 'string' && id.startsWith('local-');
}

export function newTempId(now = Date.now(), random = Math.random) {
  return `local-${now.toString(36)}-${Math.floor(random() * 36 ** 6).toString(36).padStart(4, '0')}`;
}

// 再送の待ち時間 (指数バックオフ): 2s, 4s, 8s, 16s, 32s。
export function outboxBackoffMs(attempts) {
  const n = Math.min(Math.max(1, Number(attempts) || 1), OUTBOX_MAX_ATTEMPTS);
  return 1000 * 2 ** n;
}

// エントリの形をそろえる。不正なものは null (保存データの破損や
// 古い版の項目をそのまま流さないため)。
// kind: 'ask' (新規会話。tempId を持つ) / 'answer' (既存会話。id を持つ)。
// attachments は添付の fileId を持つ最小形 (+表示用の name/url/contentType)。
export function saneOutboxEntry(job) {
  if (!job || typeof job !== 'object') return null;
  if (job.kind !== 'ask' && job.kind !== 'answer') return null;
  if (typeof job.key !== 'string' || !job.key) return null;
  if (typeof job.text !== 'string' || !job.text) return null;
  if (job.kind === 'answer' && (typeof job.id !== 'string' || !job.id)) return null;
  if (job.kind === 'ask' && (typeof job.tempId !== 'string' || !isTempId(job.tempId))) return null;
  const entry = {
    key: job.key,
    kind: job.kind,
    engine: typeof job.engine === 'string' && job.engine ? job.engine : 'Muse',
    text: job.text,
    round: Number(job.round) || 1,
    attempts: Number(job.attempts) || 0,
    nextAt: Number(job.nextAt) || 0,
    createdAt: Number(job.createdAt) || 0,
  };
  if (job.kind === 'answer') entry.id = job.id;
  if (job.kind === 'ask') entry.tempId = job.tempId;
  if (typeof job.model === 'string' && job.model) entry.model = job.model;
  if (Array.isArray(job.attachments) && job.attachments.length) {
    const atts = job.attachments
      .filter((a) => a && typeof a.fileId === 'string' && a.fileId)
      .map((a) => {
        const out = { name: typeof a.name === 'string' ? a.name : '', url: typeof a.url === 'string' ? a.url : '', fileId: a.fileId };
        if (typeof a.contentType === 'string' && a.contentType) out.contentType = a.contentType;
        return out;
      });
    if (atts.length) entry.attachments = atts;
  }
  if (typeof job.lastError === 'string' && job.lastError) entry.lastError = job.lastError;
  return entry;
}

// 追加。同じ key の古い項目は新しいものに置き換える。
export function enqueueOutbox(entries, job) {
  const entry = saneOutboxEntry(job);
  if (!entry) return Array.isArray(entries) ? entries : [];
  const rest = (Array.isArray(entries) ? entries : []).filter((e) => e && e.key !== entry.key);
  return [...rest, entry];
}

export function updateOutboxEntry(entries, key, patch) {
  return (Array.isArray(entries) ? entries : []).map((e) => (e && e.key === key ? { ...e, ...patch, key: e.key } : e));
}

export function removeOutboxEntry(entries, key) {
  return (Array.isArray(entries) ? entries : []).filter((e) => !(e && e.key === key));
}

// 送信に回してよいエントリ (試行上限内で、待ち時間が来ている)。
// 仮ID宛ての answer は、対応する ask が本物のIDへ付け替わるまで
// 送れないので除く (付け替え時に id が書き換わり、自然に対象になる)。
export function dueOutboxEntries(entries, now = Date.now()) {
  return (Array.isArray(entries) ? entries : [])
    .filter((e) => e
      && (Number(e.attempts) || 0) < OUTBOX_MAX_ATTEMPTS
      && (Number(e.nextAt) || 0) <= now
      && !(e.kind === 'answer' && isTempId(e.id)))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
}

// 次に flush を起こすまでの待ち時間 (ミリ秒)。起こすものが無ければ null。
export function nextOutboxWakeMs(entries, now = Date.now()) {
  const waits = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && (Number(e.attempts) || 0) < OUTBOX_MAX_ATTEMPTS)
    .map((e) => Math.max(0, (Number(e.nextAt) || 0) - now));
  return waits.length ? Math.min(...waits) : null;
}

export async function loadOutbox(env) {
  const value = await getLocalMeta(OUTBOX_KEY, env);
  if (!Array.isArray(value)) return [];
  return value.map(saneOutboxEntry).filter(Boolean);
}

export async function saveOutbox(entries, env) {
  await setLocalMeta(OUTBOX_KEY, Array.isArray(entries) ? entries : [], env);
}

// ---- スレッド表示の永続化 (threads ストア) ----
// 会話ごとの表示内容 (メッセージ・状態・タイトル・エンジン) を
// 端末に残し、リロード後も前回の内容を即表示してから裏で
// サーバーと揃え直す (stale-while-revalidate)。画面側の正は
// メモリの threadCache で、こちらはその永続化版。IndexedDB が
// 使えない環境では呼び出し側が失敗を握りつぶし、従来どおり
// メモリだけで動く。

// 保持する会話数の上限。メッセージ本文は大きくなりうるので、
// 保存が新しい順にこの件数だけ残して古いものは捨てる。
export const LOCAL_THREADS_MAX = 50;

// レコードの形をそろえる。不正なものは null (保存データの破損や
// 古い版の項目をそのまま画面へ流さないため)。メッセージの整形は
// 画面と同じ mergeMessages を通し、欠けた項目の除去・重複の
// 圧縮・並び替えが保存時点で済んだ形にする。
export function saneThreadRecord(record) {
  if (!record || typeof record !== 'object') return null;
  if (typeof record.id !== 'string' || !record.id) return null;
  const messages = mergeMessages([], Array.isArray(record.messages) ? record.messages : []);
  return {
    id: record.id,
    messages,
    status: typeof record.status === 'string' ? record.status : '',
    title: typeof record.title === 'string' ? record.title : '',
    engine: typeof record.engine === 'string' ? record.engine : '',
    savedAt: Number(record.savedAt) || 0,
  };
}

// 直近 max 件だけ残す世代管理。保存が新しい順に max 件を残し、
// 捨てる分の id を返す (件数が収まっていれば空)。
export function planThreadPrune(records, max = LOCAL_THREADS_MAX) {
  const list = (Array.isArray(records) ? records : [])
    .filter((r) => r && typeof r.id === 'string' && r.id);
  if (list.length <= max) return [];
  return list
    .slice()
    .sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0))
    .slice(max)
    .map((r) => r.id);
}

// 1件読む。無ければ null、壊れていても null (画面側は未取得と
// 同じ扱いになり、通常の取得へ進む)。
export async function loadLocalThread(id, env) {
  if (typeof id !== 'string' || !id) return null;
  const db = await openLocalDb(env);
  const record = await requestToPromise(
    db.transaction('threads', 'readonly').objectStore('threads').get(id)
  );
  return saneThreadRecord(record);
}

// 1件保存し、はみ出た古い分を同じトランザクションで捨てる。
export async function saveLocalThread(id, entry, env) {
  const record = saneThreadRecord({ ...(entry || {}), id, savedAt: Date.now() });
  if (!record) return;
  const db = await openLocalDb(env);
  const tx = db.transaction('threads', 'readwrite');
  const store = tx.objectStore('threads');
  store.put(record);
  const all = await requestToPromise(store.getAll());
  for (const dropId of planThreadPrune(all, LOCAL_THREADS_MAX)) store.delete(dropId);
  await txDone(tx);
}

export async function deleteLocalThread(id, env) {
  if (typeof id !== 'string' || !id) return;
  const db = await openLocalDb(env);
  const tx = db.transaction('threads', 'readwrite');
  tx.objectStore('threads').delete(id);
  await txDone(tx);
}

// セッション破棄時に端末の会話内容をまとめて消す (別の利用者が
// 同じ端末で開いたときに前の内容が見えないようにする)。
export async function clearLocalThreads(env) {
  const db = await openLocalDb(env);
  const tx = db.transaction('threads', 'readwrite');
  tx.objectStore('threads').clear();
  await txDone(tx);
}
