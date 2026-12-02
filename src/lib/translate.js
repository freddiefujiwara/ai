// 翻訳パネル (DeepL 式) の純粋関数。バックエンド (ai-gas) には
// 手を入れず、通常の ask の文面として「翻訳指示 + 原文」を組み立て、
// 返信の最新メッセージを訳文として受け取るのが前提。

// 扱う言語。value は端末内の識別子、label は表示と指示文に使う。
export const TRANSLATE_LANGS = [
{ value: 'ja', label: '日本語'},
{ value: 'en', label: '英語'},
{ value: 'zh', label: '中国語'},
];

// 原文側の「言語を検出する」(DeepL の自動検出) を表す値。
export const TRANSLATE_SOURCE_AUTO = 'auto';

export function normalizeTranslateLang(value, fallback = 'en') {
return TRANSLATE_LANGS.some((l) => l.value === value)? value: fallback;
}

export function translateLangLabel(value) {
const hit = TRANSLATE_LANGS.find((l) => l.value === value);
return hit? hit.label: '';
}

// 原文の言語の簡易判定 (文字種だけを見る)。かなを含めば日本語、
// 漢字のみなら中国語、ラテン文字なら英語、それ以外は null。
// 漢字だけの日本語 (駅名など) は中国語寄りになる割り切りの判定で、
// 用途は「検出言語の表示」と入れ替え時の原文言語の固定だけ。
export function detectLang(text) {
if (typeof text!== 'string' ||!text) return null;
if (/[ぁ-んァ-ヶ]/.test(text)) return 'ja';
if (/[一-龯]/.test(text)) return 'zh';
if (/[A-Za-z]/.test(text)) return 'en';
return null;
}

// 送信文の先頭に置くマーカー。会話として開いたときの自分の
// 吹き出し表示では、このマーカーで始まる送信文から指示を
// 取り除いて原文だけを見せる。
export const TRANSLATE_MARKER = '【翻訳依頼】';

// 翻訳リクエストの文面を組み立てる。指示は1行にまとめ、空行を
// 挟んで原文を続ける (extractOriginalText がこの形で切り分ける)。
// source が 'auto' のときは言語判定を相手に任せる。
export function buildTranslateRequest(text, { source = TRANSLATE_SOURCE_AUTO, target = 'en'} = {}) {
const targetLabel = translateLangLabel(normalizeTranslateLang(target));
const instruction = source === TRANSLATE_SOURCE_AUTO
? `次の文章の言語を自動判定して${targetLabel}に翻訳してください。訳文のみを返してください。`
: `次の${translateLangLabel(normalizeTranslateLang(source, 'ja'))}の文章を${targetLabel}に翻訳してください。訳文のみを返してください。`;
return `${TRANSLATE_MARKER}${instruction}\n\n${text}`;
}

export function isTranslateRequest(text) {
return typeof text === 'string' && text.startsWith(TRANSLATE_MARKER);
}

// 表示用: 翻訳依頼の送信文からは指示を取り除き、原文だけを返す。
// 翻訳依頼でない文 (通常の送信文・受信文) はそのまま返す。
export function extractOriginalText(text) {
if (!isTranslateRequest(text)) return text;
const idx = text.indexOf('\n\n');
return idx >= 0? text.slice(idx + 2): text;
}
