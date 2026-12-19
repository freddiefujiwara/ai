// グループ発言のメンション候補。入力中の「@…」を検出し、
// @Duet / @Muse / @Instinct / @all から選んで挿入するための純粋関数。
export const MENTION_OPTIONS = ['Duet', 'Muse', 'Instinct', 'all'];

// caret 直前の未完成メンション。単語の途中やメールアドレス風の
// @ は対象にしない。無ければ null。
export function mentionQuery(text, caret) {
  const upto = String(text || '').slice(0, caret);
  const m = upto.match(/(^|[\s　])@([A-Za-z]*)$/);
  if (!m) return null;
  const query = m[2];
  return { start: upto.length - query.length - 1, query };
}

export function mentionCandidates(query) {
  const q = String(query || '').toLowerCase();
  return MENTION_OPTIONS.filter((name) => name.toLowerCase().startsWith(q));
}

// 未完成メンションを選択した名前で置き換える。戻り値は新しい
// 本文と、挿入後のカーソル位置。
export function applyMention(text, start, caret, name) {
  const inserted = `@${name} `;
  return {
    text: String(text).slice(0, start) + inserted + String(text).slice(caret),
    caret: start + inserted.length,
  };
}
