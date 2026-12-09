// ブラウザのタブ名に未読の返信の数を出す: 「(2) AI｜藤原史和」。
// 通知 (push) は使わず、タブを開いたままの人に見える印だけにする。
export function tabTitle(base, unread) {
  const n = Number(unread);
  const clean = String(base || '').replace(/^\(\d+\)\s*/, '');
  return Number.isFinite(n) && n > 0 ? `(${n > 99 ? '99+' : n}) ${clean}` : clean;
}
