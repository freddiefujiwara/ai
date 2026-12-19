// 返信待ちの表示を、一覧のカードと会話画面で同じにする。
// 送信済み / 返信待ち n分 / 返信あり / 失敗 の4種類。純粋関数。

// 経過ミリ秒を「n分」「n時間m分」「n日」にする。1分未満は空文字。
export function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 60_000) return '';
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}分`;
  const h = Math.floor(min / 60);
  if (h >= 24) return `${Math.floor(h / 24)}日`;
  const m = min % 60;
  return m ? `${h}時間${m}分` : `${h}時間`;
}

// status: 'pending' | 'replied' | 'timeout' (サーバーの値)
// since:  最後に送った時刻 (ISO 文字列)。無ければ経過は出さない。
// failed: 手元で送信に失敗した会話か。
// 戻り値の kind は CSS クラス (status-chip.<kind>) に使う。
export function waitStatus({ status, since, now, failed } = {}) {
  if (failed) return { kind: 'failed', label: '失敗' };
  if (status === 'replied') return { kind: 'replied', label: '返信あり' };
  if (status === 'sent') return { kind: 'pending', label: '送信済み' };
  if (status === 'pending' || status === 'timeout') {
    const t = typeof since === 'string' && since ? Date.parse(since) : NaN;
    const elapsed = Number.isNaN(t) ? NaN : Math.max(0, (now ?? Date.now()) - t);
    const text = formatElapsed(elapsed);
    if (status === 'pending' && !text && Number.isFinite(elapsed)) {
      return { kind: 'pending', label: '送信済み' };
    }
    return { kind: status, label: text ? `返信待ち ${text}` : '返信待ち' };
  }
  return { kind: 'replied', label: String(status || '') };
}
