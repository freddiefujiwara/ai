// 一覧で未読 (返信ありの新着マーク) を検出した時点で、その会話の
// 本文を裏で取得してキャッシュに載せるための判定 (純関数)。
// 取得そのものは App.vue が行う。API や DOM には触らない。
//
// 背景: バッジは一覧の定期更新で付くが、本文はクリックして会話を
// 開いたときに初めて取りに行く。Slack 経由の会話ではその取得が
// サーバー側の返信取り込みを待つため、クリックから表示まで時間が
// かかっていた。未読を検出した時点で先に取っておけば、クリック時は
// キャッシュの新しい本文がそのまま表示される。
import { isUnread } from './seen.js';

// 「この返信を取得済みか」を見る印。last_reply_id があればそれ、
// 無い旧バックエンドではラウンド。同じ印の取得済み分は取り直さず、
// 新しい返信が来て印が変わったら取り直す。
export function unreadMarker(request) {
  if (!request) return '';
  const latest = typeof request.last_reply_id === 'string' && request.last_reply_id
    ? request.last_reply_id
    : '';
  return latest ? `reply:${latest}` : `round:${Number(request.round || 1)}`;
}

// 裏で本文を取得すべき会話を選ぶ。条件:
// - 未読 (返信ありで、まだ見ていない返信がある)
// - 今開いている会話ではない (詳細側のポーリングが拾う)
// - 同じ印を取得済み・取得中ではない (未読のあいだ一覧更新のたびに
//   取り直さない)
// 戻り値は { id, marker, engine } の配列。仮ID (local-…) の除外は
// 呼び出し側で行う (ここでは ID 形式を知らない)。
export function prefetchTargets(requests, seen, prefetchedMarkers, currentId) {
  const out = [];
  for (const r of requests || []) {
    if (!r || !r.id || r.id === currentId) continue;
    if (!isUnread(r, seen)) continue;
    const marker = unreadMarker(r);
    if (!marker) continue;
    if (prefetchedMarkers && prefetchedMarkers.get(r.id) === marker) continue;
    out.push({ id: r.id, marker, engine: r.engine });
  }
  return out;
}

// 一覧に残っていない会話の印は落とす (印が際限なく増えないように)。
export function prunePrefetchMarkers(prefetchedMarkers, requests) {
  const ids = new Set((requests || []).map((r) => r && r.id));
  const out = new Map();
  for (const [id, marker] of prefetchedMarkers || []) {
    if (ids.has(id)) out.set(id, marker);
  }
  return out;
}
