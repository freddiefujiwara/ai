// 長い会話で日付の切れ目を見やすくする。端末ローカルの日付で区切る。
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

function dayStart(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

// 解釈できない値は空文字。
export function dayKey(iso) {
  if (typeof iso !== 'string' || !iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function dayLabel(iso, now = new Date()) {
  if (!dayKey(iso)) return '';
  const d = new Date(iso);
  const diffDays = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
  if (diffDays === 0) return '今日';
  if (diffDays === 1) return '昨日';
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
}

// メッセージ配列に、日付が前のメッセージと変わるところだけ sep (ラベル)
// を付けて返す。最初のメッセージには必ず付ける (時刻があれば)。
export function withDateSeparators(messages, now = new Date()) {
  let prev = '';
  return (messages || []).map((m) => {
    const key = dayKey(m && m.at);
    if (!key || key === prev) return { ...m, sep: '' };
    prev = key;
    return { ...m, sep: dayLabel(m.at, now) };
  });
}
