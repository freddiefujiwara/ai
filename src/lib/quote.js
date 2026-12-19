// 返信を「> 」付きで入力欄へ引用する (長い返信は先頭の一部だけ)。
// 通常会話もグループ会話もこれを使う。
export const QUOTE_MAX = 300;
export function quotedDraft(draft, text) {
  const trimmed = String(text || '').trim();
  const cut = trimmed.length > QUOTE_MAX ? trimmed.slice(0, QUOTE_MAX) + '…' : trimmed;
  const quoted = cut.split('\n').map((l) => '> ' + l).join('\n');
  const base = draft ? draft.replace(/\s+$/, '') + '\n\n' : '';
  return base + quoted + '\n\n';
}
