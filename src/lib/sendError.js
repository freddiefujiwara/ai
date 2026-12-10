// 送信に失敗した理由を、画面に出せる短い日本語にする。
// 内部のメッセージ (HTTP 500 など) はそのまま出さず、種類で分ける。
export function sendErrorReason(err) {
  const msg = String((err && err.message) || '');
  const name = String((err && err.name) || '');
  if (name === 'AbortError') return '応答が時間内に返りませんでした (通信が遅いか、混み合っています)。';
  if (err instanceof TypeError || /failed to fetch|network|load failed/i.test(msg)) {
    return 'ネットワークに接続できませんでした。';
  }
  if (/too long/i.test(msg)) return '文が長すぎました。分けて送ってください。';
  if (msg === 'unauthorized') return 'ログインの有効期限が切れていました。もう一度ログインしてから再送してください。';
  if (/^HTTP 5\d\d$/.test(msg)) return 'サーバーが一時的に応答しませんでした。';
  if (/^HTTP 4\d\d$/.test(msg)) return `サーバーに受け付けられませんでした (${msg})。`;
  if (/api_not_configured/.test(msg)) return 'このページはAPIにつながっていません。';
  return msg ? `サーバーからエラーが返りました (${msg.slice(0, 60)})。` : '原因は分かりませんでした。';
}
