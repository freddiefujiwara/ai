// 返信文 (受信メッセージ) の Markdown レンダリング。
// /blog と同じ marked を使うが、こちらはメール経由で届く文面を
// 相手にするため、生HTMLは DOMPurify で必ず浄化してから渡す。
// 送信文 (自分が書いた文) には使わない: App.vue 側で受信側だけに
// 適用する。

import { marked } from 'marked';
import DOMPurify from 'dompurify';

// チャットの返信は1行改行がそのまま改行の意味を持つことが多いので、
// blog (デフォルト) と違って breaks: true で改行として出す。
marked.setOptions({ breaks: true });

// リンクは新規タブで開く。marked の出力に後付けするのではなく、
// 浄化の最終段で a 要素へ属性を付け、危険な href は DOMPurify が
// 先に落とした後であることを保証する。
let linkHookReady = false;
function ensureLinkHook() {
  if (linkHookReady) return;
  linkHookReady = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && node.hasAttribute('href')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener');
      // 文面がそのまま URL のリンクは、ドメイン名つきの簡易カードにする
      // (OGP の取得は行わない: 外部サイトへ余計に通信しないため)。
      const href = node.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href) && node.textContent.trim() === href) {
        try {
          node.setAttribute('data-host', new URL(href).hostname.replace(/^www\./, ''));
          node.classList.add('link-card');
        } catch (e) { /* 不正な URL はそのまま */ }
      }
    }
  });
}

// Slack 経由の返信 (instinct) は、Slack の text 形式のまま届く:
// 改行が空白に潰れ、段落は二重空白、箇条書きは「 • 」、太字は
// *...* (アスタリスク1つ)、リンクは <URL|表示文> という形になる。
// そのまま marked に渡すと改行なしの1段落になってしまうため、
// Markdown として解釈できる形へ寄せてから渡す。
// Muse / Groq の返信は最初から Markdown (改行あり) なので、
// 潰れた形の変換は改行を含まない文面にだけ適用し、通常の
// Markdown の斜体 (*...*) 等を壊さない。
function normalizeSlackText(text) {
  let out = text;

  // Slack 形式のリンク <URL|表示文> / <URL> は改行の有無によらず
  // Markdown リンクへ。表示文中の ] はリンクを壊すので逃がす。
  out = out.replace(/<(https?:\/\/[^>\s|]+)(?:\|([^>]*))?>/g, (m, url, label) => {
    const labelText = (label || url).replace(/([[\]])/g, '\\$1');
    return `[${labelText}](${url})`;
  });
  // 行頭の • 箇条書きと、引用の &gt; はそのまま Markdown へ。
  out = out.replace(/^[ \t]*•[ \t]+/gm, '- ');
  out = out.replace(/^&gt;[ \t]*/gm, '> ');

  if (out.includes('\n')) return out;

  // ここから先は改行が潰れた文面だけの変換。
  // コード (```...``` と `...`) の中身は変換対象から外す。
  const protectedParts = [];
  const protect = (value) => {
    protectedParts.push(value);
    return `\u0000${protectedParts.length - 1}\u0000`;
  };
  out = out.replace(/```\s*([\s\S]*?)\s*```/g, (m, inner) => {
    // 潰れたコードブロックは行の区切りも空白になっている。
    // 「 ・項目」と文末「。 」を手がかりに行へ戻す。
    const lines = inner.trim()
      .replace(/\s+・/g, '\n・')
      .replace(/。\s+(?=\S)/g, '。\n');
    return protect(`\n\n\`\`\`\n${lines}\n\`\`\`\n\n`);
  });
  out = out.replace(/`[^`\n]+`/g, (m) => protect(m));

  // 番号付き項目は「経緯: 1. ...  2. ...」のように空白で
  // つながって来るので、項目の前で改行する。
  out = out.replace(/([:：。])\s+(\d+)\.\s+/g, '$1\n$2. ');
  out = out.replace(/\s{2,}(\d+)\.\s+/g, '\n$1. ');
  // 「 • 項目」「 ・項目」は箇条書きとして改行する。
  out = out.replace(/\s+•\s+/g, '\n- ');
  out = out.replace(/\s+・(?=\S)/g, '\n- ');
  // 引用は文の途中に &gt; でつながって来ることもある。
  out = out.replace(/\s+&gt;[ \t]*/g, '\n\n> ');
  // 段落の区切りは二重空白で来る。
  out = out.replace(/[ \t]{2,}/g, '\n\n');
  // 段落頭の引用 &gt; (上の行頭変換では拾えない位置)。
  out = out.replace(/(^|\n)&gt;[ \t]*/g, '$1> ');
  // Slack の太字 *...* と取り消し ~...~ を Markdown へ。
  // **太字** は対象にしない (前後が * のものは除く)。
  out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '**$1**');
  out = out.replace(/(?<!~)~([^~\n]+)~(?!~)/g, '~~$1~~');

  return out.replace(/\u0000(\d+)\u0000/g, (m, i) => protectedParts[Number(i)]);
}

// Markdown 文字列を浄化済み HTML 文字列にする。
// - img は許可しない (添付画像は App.vue の別枠表示が担う)。
// - script 等の危険な要素・属性・URLスキームは DOMPurify の
//   デフォルトで除去される。
export function renderMarkdown(text) {
  ensureLinkHook();
  const source = typeof text === 'string' ? normalizeSlackText(text) : '';
  const raw = marked.parse(source);
  return DOMPurify.sanitize(raw, { FORBID_TAGS: ['img'] });
}
