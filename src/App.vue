<script setup>
import { ref, shallowRef, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import TranslateHistory from './components/TranslateHistory.vue';
import GroupChat from './components/GroupChat.vue';
import { GOOGLE_CLIENT_ID, API_URL } from './config.js';
import { loadSession, saveSession, clearSession } from './lib/session.js';
import { exchangeSession, shareLogin, issueShareLink, ask, answer, result, listRequests, searchRequests, rename, markRead, deleteRequest, deleteAllRequests, uploadImage, uploadVideo } from './lib/api.js';
import { createGroqDirectClient } from './lib/groq-direct.js';
import { withDateSeparators } from './lib/dateSep.js';
import { tabTitle } from './lib/tabTitle.js';
import { sendErrorReason } from './lib/sendError.js';
import {
  isTempId, newTempId, enqueueOutbox, updateOutboxEntry, removeOutboxEntry,
  dueOutboxEntries, nextOutboxWakeMs, outboxBackoffMs, OUTBOX_MAX_ATTEMPTS,
  loadOutbox, saveOutbox, closeLocalDb,
  addPendingDelete, removePendingDelete, loadPendingDeletes, savePendingDeletes, DELETE_MAX_ATTEMPTS,
  loadLocalThread, saveLocalThread, deleteLocalThread, clearLocalThreads,
  loadLocalList, saveLocalList, clearLocalList,
} from './lib/localDb.js';
import { waitStatus } from './lib/waitStatus.js';
import { buildMeter } from './lib/meter.js';
import { normalizeRequests, mergeMessages, sameMessages, messageKey, threadTitle, shouldPoll, formatDateTime, displayTitle, normalizeEngine, engineLabel, isSlackEngine } from './lib/chat.js';
import { loadEnginePref, saveEnginePref } from './lib/engine.js';
import { GROQ_MODELS, loadGroqModelPref, saveGroqModelPref } from './lib/model.js';
import { threadIdFromPath, listPath, parseRoutePath, parseRouteQuery, buildRouteUrl, parseShareTokenHash } from './lib/route.js';
import { loadSeen, saveSeen, seedSeen, markSeen, pruneSeen, unreadIds } from './lib/seen.js';
import { prefetchTargets, prunePrefetchMarkers } from './lib/prefetch.js';
import { renderMarkdown } from './lib/markdown.js';
import { buildReloadUrl, detectNewVersion } from './lib/versionCheck.js';
import { registerWebMcpTools } from './webmcp.js';
import { createWebMcpTools } from './webmcpTools.js';
import { saveDrafts, takeDrafts, clearDrafts } from './lib/draft.js';
import { createGroup, sendGroup } from './lib/groupChat.js';
import { mentionQuery, mentionCandidates, applyMention } from './lib/mention.js';
import { isAttachableImage, shrinkImage, ATTACH_MAX_COUNT, ATTACH_MAX_BYTES } from './lib/attachImage.js';
import { compressVideo } from './lib/compressVideo.js';
import { isAttachableVideo, isVideoAttachment, drivePreviewUrl, videoPreviewUrl, VIDEO_MAX_COUNT, VIDEO_MAX_BYTES } from './lib/attachVideo.js';
import {
  TRANSLATE_LANGS, TRANSLATE_SOURCE_AUTO, detectLang, translateLangLabel,
  buildTranslateRequest, extractOriginalText, isTranslateRequest,
  parseTranslateRequest,
} from './lib/translate.js';

// スレッド毎URLの土台。本番は "/ai/"、ステージングは
// "/ai/staging/" (Vite の BASE_URL)。深リンクの復元は
// index.html / 404.html の spa-github-pages 方式が担う。
const BASE_URL = import.meta.env.BASE_URL;
const appBase = listPath(BASE_URL);

const session = ref(null);
// Never cache a capability across sessions or infer it from a URL.
const duetSession = shallowRef(null);
const groupSession = shallowRef(null);
const groupAvailable = computed(() => !!session.value && groupSession.value === session.value);
const duetAvailable = computed(() => !!session.value && duetSession.value === session.value);
// キャッシュを表示できる状態と、送信可能な状態を分ける。
// 保存済みの期限だけでなく、同じセッションのサーバー応答を使う。
const sessionCheck = ref('checking');
const sessionConfirmedAt = ref(null);
const SESSION_CONFIRM_MAX_MS = 60_000;
let sessionCheckEpoch = 0;
function resetSessionCheck() {
  duetSession.value = null;
  groupSession.value = null;
  sessionCheckEpoch += 1;
  sessionCheck.value = 'checking';
  sessionConfirmedAt.value = null;
}
function confirmSession(candidate, epoch) {
  if (session.value !== candidate || sessionCheckEpoch !== epoch) return;
  const now = Date.now();
  nowMs.value = now;
  sessionConfirmedAt.value = now;
  sessionCheck.value = 'confirmed';
  void flushOutbox();
}
// Groq 直接呼び出しのクライアント (lib/groq-direct.js)。鍵の
// 取得・メモリ保持はモジュール側が担う。セッショントークンに
// 紐づくため、トークンが変わったら作り直す。
let groqClient = null;
let groqClientToken = null;

function groqDirectClient() {
  const token = session.value?.token;
  if (!token) return null;
  if (!groqClient || groqClientToken !== token) {
    groqClient = createGroqDirectClient({ apiUrl: API_URL, sessionToken: token, app: 'ai' });
    groqClientToken = token;
  }
  return groqClient;
}

function resetGroqClient() {
  groqClient = null;
  groqClientToken = null;
}

// 手元にある会話のやり取りを Groq の messages 形式 (文脈) に
// 変換し、新しい送信文を最後に足す。'out' = 利用者 (user)、
// 'in' = AI の返信 (assistant)。messages は script の後半で
// 定義されるが、呼ばれるのは実行時なので問題ない。
function groqContextMessages(newText) {
  const out = [];
  for (const m of messages.value) {
    if (!m || typeof m.text !== 'string' || !m.text) continue;
    // 送信直後の仮表示 (今送る文そのもの) は末尾で足すので除く。
    if (isOptimisticOut(m)) continue;
    out.push({ role: m.direction === 'in' ? 'assistant' : 'user', content: m.text });
  }
  out.push({ role: 'user', content: newText });
  return out;
}
const signingIn = ref(false);
const googleScriptError = ref(false);
const bootError = ref('');
const signinEl = ref(null);
// 一時アクセスリンクの発行 (ページ下部のカード。他アプリと同じ
// 流儀)。発行したリンクは画面にだけ保持し、端末には保存しない。
const shareExchanging = ref(false);
const confirmIssueShareLink = ref(false);
const issuingShareLink = ref(false);
const issuedShareLink = ref('');
const issuedShareLinkExpiresAt = ref('');
const shareLinkError = ref('');
const shareLinkCopied = ref(false);
const shareLinkInputEl = ref(null);

// 起動直後のデフォルト画面は翻訳パネル。開いた URL が会話の深リンク
// (または新しい依頼 /ai/new) を指すなら、最初の描画からスレッド側の
// 画面にする。会話の内容は端末の保存分から即表示し (onMounted)、
// 一覧の取得 (遅いことがある) を待つ間だけ翻訳画面が出る、という
// 深リンクの不具合を防ぐ。
function initialView() {
  const r = readRoute();
  if (r.view === 'new' || r.threadId) return 'thread';
  if (r.view === 'groups') return 'thread'; // 旧グループURLは依頼へ寄せる
  return 'translate';
}
// デスクトップ幅 (900px以上) では「依頼」を2ペイン (左: 一覧 / 右: 会話)
// で表示する。スマホ幅は従来どおり1カラムで画面を切り替える。
const WIDE_QUERY = '(min-width: 900px)';
const wideMql = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_QUERY) : null;
const isWide = ref(!!(wideMql && wideMql.matches));
function onWideChange(e) {
  isWide.value = e.matches;
}
if (wideMql) {
  if (wideMql.addEventListener) wideMql.addEventListener('change', onWideChange);
  else if (wideMql.addListener) wideMql.addListener(onWideChange);
}
const view = ref(initialView()); // 'thread' | 'translate' (一覧は常にサイドバー/ドロワー)
// スマホ幅の一覧ドロワー (☰ で左から重なって出る)。PC幅では使わない。
const drawerOpen = ref(false);
function openDrawer() {
  if (isWide.value || view.value === 'translate' || !session.value) return;
  drawerOpen.value = true;
}
function closeDrawer() {
  drawerOpen.value = false;
}
// 左端からの右スワイプで開き、ドロワー上の左スワイプで閉じる。
let swipeStart = null;
function onTouchStart(e) {
  const t = e.touches && e.touches[0];
  swipeStart = t ? { x: t.clientX, y: t.clientY } : null;
}
function onTouchEnd(e) {
  const st = swipeStart;
  swipeStart = null;
  const t = e.changedTouches && e.changedTouches[0];
  if (!st || !t) return;
  const dx = t.clientX - st.x;
  const dy = Math.abs(t.clientY - st.y);
  if (dy > 60 || Math.abs(dx) < 60) return;
  if (!drawerOpen.value && st.x <= 28 && dx > 0) openDrawer();
  else if (drawerOpen.value && dx < 0) closeDrawer();
}
function onDrawerKey(e) {
  if (e.key === 'Escape' && drawerOpen.value) closeDrawer();
}
const requests = ref([]);
// PC幅のサイドバーの開閉 (アイコンだけに縮められる)。端末の好みとして覚える。
const SIDEBAR_KEY = 'ai:sidebar:v1';
function loadSidebarCollapsed() {
  try { return localStorage.getItem(SIDEBAR_KEY) === 'collapsed'; } catch { return false; }
}
const sidebarCollapsed = ref(loadSidebarCollapsed());
function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  try { localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed.value ? 'collapsed' : 'open'); } catch { /* 保存できなくても開閉自体は使える */ }
}
function railInitial(r) {
  return Array.from(displayTitle(r).trim())[0] || '・';
}
// 本文検索 (サーバー側) でヒットした会話ID。題名・先頭行の端末内の絞り込みに足す。
const bodyHitIds = ref(new Set());
let bodySearchSeq = 0;
let bodySearchTimer = null;
const listQuery = ref(''); // サイドバー/一覧の絞り込み (端末内のみ)

const listLoading = ref(false);
const listLoadedOnce = ref(false); // 一覧を一度でも取得できたか (以降は読み込み表示で一覧を隠さない)
const listRefreshing = ref(false);
const listError = ref('');

const currentId = ref(null);
const currentStatus = ref('');
const currentTitle = ref('');
// 会話のエンジン。既存会話はサーバーの値が正 (currentEngine)、
// 新規会話は端末に覚えた前回の選択 (newEngine) から始める。
const currentEngine = ref('Muse'); // 既存会話用 (サーバー値で上書き)
const newEngine = ref('instinct');
try { newEngine.value = loadEnginePref(); } catch { /* 既定の Instinct */ }
const effectiveEngine = computed(() => (currentId.value ? currentEngine.value : newEngine.value));
const chatOptions = {
  'muse-slack': { label: 'Muse', note: 'Slack経由・作業向き' },
  instinct: { label: 'Instinct', note: 'Slack経由・作業向き' },
  groq: { label: 'Groq', note: '即時応答' },
  duet: { label: 'Duet', note: 'Claude Duet・Slack経由' },
  group: { label: 'グループ', note: 'Muse・Instinct・Duet' },
};
const chatOptionKeys = computed(() => {
  const keys = duetAvailable.value
    ? ['muse-slack', 'instinct', 'groq', 'duet'] : ['instinct', 'muse-slack', 'groq'];
  return groupAvailable.value ? [...keys, 'group'] : keys;
});
// Groq のモデル選択。チャットと翻訳パネルで共有し、エンジンの
// 好みと同じく端末に覚える (送信時に保存)。サーバー側の許可
// リスト外は送っても既定に倒れる。
const groqModel = ref('openai/gpt-oss-120b');
try { groqModel.value = loadGroqModelPref(); } catch { /* 既定のモデル */ }
// 翻訳画面でのモデルが「明示的に選ばれた」かどうか。明示の出所は
// URL のモデル指定と、モデル選択プルダウンでの変更 (チャット側
// での選択も引き継ぎとして明示扱い)。false の間は「自動の既定」
// で、下の autoTranslateModel が言語に追随して入れ替える。
const modelExplicit = ref(false);
// 自動の既定で groqModel を入れ替えている最中の印。watch 側で
// 「自動の既定は端末の好みに保存しない」ために使う。
let applyingAutoModel = false;

// 翻訳画面のモデルの自動の既定。中国語 (zh) が原文・訳先の
// どちらかに含まれれば Qwen、それ以外は端末の好み (無ければ
// 既定の 120B)。優先順位は: URL の明示 > 利用者の明示選択 >
// 中国語が絡む場合の Qwen > 保存済みの好み > 既定の 120B。
// 自動で入れ替えた値は好みへ保存しない (好みは明示選択だけが
// 更新する)。
function autoTranslateModel() {
  const zh = translateSource.value === 'zh' || translateTarget.value === 'zh';
  const target = zh ? 'qwen/qwen3.8-27b' : loadGroqModelPref();
  if (groqModel.value !== target) {
    applyingAutoModel = true;
    groqModel.value = target;
  }
}

// モデル選択プルダウンの変更 = 明示選択。以後は言語が変わっても
// 自動の既定には戻さない。
function onGroqModelChange(event) {
  applyingAutoModel = false;
  groqModel.value = event.target.value;
  modelExplicit.value = true;
}
const composerPlaceholder = computed(() =>
  effectiveEngine.value === 'groq' ? 'Groqへの質問を書く（即時応答）'
    : effectiveEngine.value === 'instinct' ? 'Instinctへの依頼を書く（Slack経由）'
      : effectiveEngine.value === 'muse-slack' ? 'Museへの依頼を書く（Slack経由）'
        : effectiveEngine.value === 'duet' ? 'Duetへの依頼を書く（Slack経由）'
          : effectiveEngine.value === 'group' ? 'グループへの発言を書く（@Muse / @Instinct / @Duet / @all）'
            : 'Museへの依頼を書く');
// 翻訳パネル (DeepL 式の専用画面)。原文・訳先・訳文と実行状態を
// ここに持ち、Groq のときはブラウザから Groq を直接呼んで即時に
// 表示し、裏で ai-gas に登録して会話履歴に残す (直接経路が使え
// ない場合は従来の ask + result ポーリングにフォールバック)。
// エンジンはチャット側の
// 既定 (Muse) とは独立に、翻訳では Groq を既定にする (即時応答
// が向くため)。切り替えはパネル内のエンジン切替で行う。
const translateEngine = ref('groq');
const translateSource = ref(TRANSLATE_SOURCE_AUTO);
const translateTarget = ref('en');
const translateInput = ref('');
const translateOutput = ref('');
const translateStatus = ref(''); // '' | 'pending' | 'replied' | 'timeout' | 'error'
let translateId = null;
let translateTimer = null;
// 実行中の翻訳のエンジンと次回ポーリングまでの間隔。instinct は
// 受付の短い返信の後に本回答が来るため、replied 後も取り直す。
let translateRunEngine = '';
let translatePollMs = 5000;
// ai-gas (GAS + Sheets) の応答は遅いことがあるため、翻訳まわりの
// API だけ待ち時間を長く取る。結果取得が一時的に失敗しても、
// すぐエラーにせずポーリングを続けて回復を待つ。
const TRANSLATE_API_TIMEOUT_MS = 90_000;
const TRANSLATE_RESULT_ERROR_LIMIT = 6;
let translateResultErrors = 0;
let translateRunText = '';
let translateRunTarget = '';
let translateRunStartedAt = 0;
// 翻訳履歴 (翻訳画面の下に並べる)。裏会話のうち種別が翻訳のもの
// だけを ai-gas の list (kind=translate) で取り、各行の原文・訳文は
// result で詰める。一覧画面 (list) 側はサーバーが翻訳を除いて
// 返すため、ここでは翻訳だけを別に持つ。
const translateHistory = ref([]);
const translateHistoryLoading = ref(false);
const translateHistoryLoadedOnce = ref(false); // 初回成功前は空表示しない
const translateHistoryError = ref('');
// 翻訳履歴側の削除済みIDの墓標 (一覧側の deletedIds と同じ仕組み)。
// 削除前に始まった履歴の再取得が古い応答で完了しても、消した
// 翻訳が復活しないようにする。サーバーの履歴一覧から消えたことが
// 確認できたIDは、その時点で墓標を外す。
const deletedHistoryIds = ref(new Set());
// 翻訳履歴の全削除で画面から落とす対象ID。履歴の表示行は最大20件に
// 絞るため、読み込み時点で種別が翻訳だった全IDを保持する (一覧側の
// 対象は requests の全件を使う)。サーバー側の削除は delete_all が
// 種別ごと全件を消すので、ここは画面の楽観更新と確認件数の表示用。
const translateAllIds = ref([]);
let translateHistoryInFlight = null;
const TRANSLATE_HISTORY_LIMIT = 20;
// 入れ替え用: 自動判定で最後に検出できた原文言語。検出できない
// 間はこの前回値で補い、それも無ければ日本語に倒す。
const lastTranslateSource = ref('ja');
const detectedLang = computed(() => detectLang(translateInput.value));
watch(detectedLang, (lang) => { if (lang) lastTranslateSource.value = lang; });
const effectiveTranslateSource = computed(() =>
  translateSource.value !== TRANSLATE_SOURCE_AUTO
    ? translateSource.value
    : (detectedLang.value || lastTranslateSource.value));
const messages = ref([]);
const draft = ref('');
// 入力中の文は会話ごとに保持する (Slack と同じ)。draft は今開いている
// 画面の入力欄で、別の画面へ移るときにここへ退避し、戻ると復元する。
// キーは会話ID、新しい依頼の画面は NEW_DRAFT_KEY。
const NEW_DRAFT_KEY = '__new__';
const draftStore = new Map();
// 添付画像も下書きと同じく会話ごとに保持する (Slack と同じ)。
// ただしリロード後は復元しない (stashDrafts には乗せない)。
// 各項目は { key, name, thumb, fileId, url, uploading, error }。
const attachmentStore = new Map();
const attachments = ref([]);
let attachmentSeq = 0;
watch(() => currentId.value, (now, prev) => {
  const from = prev || NEW_DRAFT_KEY;
  if (draft.value) draftStore.set(from, draft.value);
  else draftStore.delete(from);
  if (attachments.value.length) attachmentStore.set(from, attachments.value);
  else attachmentStore.delete(from);
  draft.value = draftStore.get(now || NEW_DRAFT_KEY) || '';
  attachments.value = attachmentStore.get(now || NEW_DRAFT_KEY) || [];
}, { flush: 'sync' });
const currentDraftKey = () => currentId.value || NEW_DRAFT_KEY;
function clearDraftFor(key) {
  if (key === currentDraftKey()) {
    draft.value = '';
    attachments.value = [];
  } else {
    draftStore.delete(key);
    attachmentStore.delete(key);
  }
}
// Groq は画像を扱えない (サーバーも弾く) ので添付は Muse / Instinct だけ。
const canAttach = computed(() => effectiveEngine.value !== 'groq');
const attachmentsUploading = computed(() => attachments.value.some((a) => a.uploading));
const attachError = ref('');
const attachInputEl = ref(null);
const composerTextareaEl = ref(null);
watch(draft, () => { void nextTick(resizeComposer); });
watch([view, currentId], () => { void nextTick(resizeComposer); });

async function addAttachmentFiles(files) {
  nowMs.value = Date.now();
  if (!canSendChat.value) return;
  attachError.value = '';
  for (const file of files) {
    if (attachments.value.length >= ATTACH_MAX_COUNT) {
      attachError.value = `添付は${ATTACH_MAX_COUNT}件までです`;
      break;
    }
    const isVideo = isAttachableVideo(file);
    if (!isVideo && !isAttachableImage(file)) {
      attachError.value = '添付できるのは PNG / JPEG / WebP / GIF / MP4 / MOV / WebM です';
      continue;
    }
    if (isVideo) {
      if (file.size > VIDEO_MAX_BYTES) {
        attachError.value = '100MB を超える動画は添付できません';
        continue;
      }
      if (attachments.value.filter((a) => a.kind === 'video').length >= VIDEO_MAX_COUNT) {
        attachError.value = '動画は1本までです';
        continue;
      }
    } else if (file.size > ATTACH_MAX_BYTES && String(file.type).toLowerCase() === 'image/gif') {
      attachError.value = '10MB を超える画像は添付できません';
      continue;
    }
    const item = {
      key: ++attachmentSeq,
      kind: isVideo ? 'video' : 'image',
      name: String(file.name || (isVideo ? 'video' : 'image')),
      thumb: '', previewUrl: isVideo ? videoPreviewUrl(file) : '',
      fileId: '', url: '', contentType: '', uploading: true, error: '',
    };
    attachments.value = [...attachments.value, item];
    try {
      // 動画は8MiBずつの分割アップロード (1回のPOSTでは100MBを
      // 送れないため)。画像は縮小して1回で送る。
      const data = isVideo
        ? await uploadVideo(session.value.token, await (async () => {
          // 大きい動画は送る前にブラウザで縮める。使えない・失敗した時は
          // 元の動画がそのまま返るので、送信は必ず続けられる。
          item.compressing = true;
          item.compressPercent = 0;
          attachments.value = [...attachments.value];
          try {
            const r = await compressVideo(file, {
              onProgress: (p) => {
                item.compressPercent = Math.round(p * 100);
                attachments.value = [...attachments.value];
              },
            });
            return r.file;
          } finally {
            item.compressing = false;
            attachments.value = [...attachments.value];
          }
        })(), {
          onProgress: (done, total) => {
            item.progress = { done, total };
            attachments.value = [...attachments.value];
          },
        })
        : await (async () => {
          const prepared = await shrinkImage(file);
          item.thumb = `data:${prepared.contentType};base64,${prepared.dataBase64}`;
          attachments.value = [...attachments.value];
          const uploaded = await uploadImage(session.value.token, prepared);
          uploaded.attachment.contentType = uploaded.attachment.contentType || prepared.contentType;
          return uploaded;
        })();
      item.fileId = data.attachment.fileId;
      item.url = data.attachment.url;
      item.contentType = data.attachment.contentType || String(file.type).toLowerCase();
      item.name = data.attachment.name || item.name;
      item.uploading = false;
    } catch (e) {
      if (handleAuthFailure(e)) {
        attachments.value = attachments.value.filter((a) => a.key !== item.key);
        return;
      }
      item.uploading = false;
      item.error = String((e && e.message) || 'upload_failed');
    }
    attachments.value = [...attachments.value];
  }
}

function removeAttachment(item) {
  attachments.value = attachments.value.filter((a) => a.key !== item.key);
  attachError.value = '';
}

function onAttachButtonClick() {
  if (attachInputEl.value) attachInputEl.value.click();
}

function onAttachInputChange(e) {
  const files = Array.from((e.target && e.target.files) || []);
  if (e.target) e.target.value = '';
  if (files.length) void addAttachmentFiles(files);
}

function onComposerPaste(e) {
  if (!canAttach.value) return;
  const files = Array.from((e.clipboardData && e.clipboardData.files) || [])
    .filter((f) => String(f.type || '').startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  void addAttachmentFiles(files);
}

function onComposerDrop(e) {
  if (!canAttach.value) return;
  const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
    .filter((f) => String(f.type || '').startsWith('image/') || String(f.type || '').startsWith('video/'));
  if (!files.length) return;
  void addAttachmentFiles(files);
}

// PC幅の Enter の動作は端末の好み (localStorage)。既定は「Enterで送信」
// (Shift+Enter は改行)。「Enterで送信」をオフにすると Enter は改行、
// Ctrl/⌘+Enter で送信。日本語変換中の Enter は確定なので、どちらの
// 設定でも送信しない。スマホ幅の Enter は常に改行。
// Ctrl/⌘+Enter はどの幅でも送信。
const ENTER_SEND_KEY = 'ai:enter-send:v1';
function loadEnterSends() {
  try { return localStorage.getItem(ENTER_SEND_KEY) !== 'off'; } catch { return true; }
}
const enterSends = ref(loadEnterSends());
function setEnterSends(on) {
  enterSends.value = on;
  try { localStorage.setItem(ENTER_SEND_KEY, on ? 'on' : 'off'); } catch { /* 保存できなくても切り替え自体は使える */ }
}
const mentionPick = ref(null);
const mentionList = computed(() => mentionPick.value ? mentionCandidates(mentionPick.value.query) : []);
function updateMentionPick() {
  if (effectiveEngine.value !== 'group' || currentId.value) { mentionPick.value = null; return; }
  const caret = composerTextareaEl.value?.selectionStart ?? draft.value.length;
  const found = mentionQuery(draft.value, caret);
  mentionPick.value = found && mentionCandidates(found.query).length ? { ...found, index: 0 } : null;
}
function pickMention(name) {
  const input = composerTextareaEl.value;
  const caret = input?.selectionStart ?? draft.value.length;
  if (!mentionPick.value) return;
  const applied = applyMention(draft.value, mentionPick.value.start, caret, name);
  draft.value = applied.text;
  mentionPick.value = null;
  void nextTick(() => { input?.focus(); input?.setSelectionRange(applied.caret, applied.caret); });
}
function onComposerKeydown(e) {
  if (mentionPick.value && !e.isComposing) {
    const list = mentionList.value;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      mentionPick.value = { ...mentionPick.value, index: (mentionPick.value.index + delta + list.length) % list.length };
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      pickMention(list[mentionPick.value.index]);
      return;
    }
    if (e.key === 'Escape') { mentionPick.value = null; return; }
  }
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  const modified = e.metaKey || e.ctrlKey;
  if (modified || (isWide.value && enterSends.value && !e.shiftKey && !e.altKey)) {
    e.preventDefault();
    send();
  }
}
const sending = ref(false);
const optimisticKey = ref(''); // 送信直後の仮表示のキー (showOptimisticOut)
// 文字数の上限。サーバー(ai-gas)と同じ値: Muse(メール経由)は4000字、
// Instinct・Muse（Slack経由）と Groq は20000字。
const PROMPT_LIMITS = { Muse: 4000, instinct: 20000, groq: 20000, 'muse-slack': 20000, duet: 20000, group: 18000 };
const activeEngine = computed(() => normalizeEngine(currentId.value ? currentEngine.value : newEngine.value));
const draftLimit = computed(() => PROMPT_LIMITS[activeEngine.value] || 4000);
const draftLength = computed(() => draft.value.trim().length);
const draftTooLong = computed(() => draftLength.value > draftLimit.value);
const threadError = ref('');
const threadLoading = ref(false);
// 会話ごとの最後に取得した内容。開き直したときはこれを先に表示し、
// 読み込み表示は出さずに背景で取り直す (stale-while-revalidate)。
const threadCache = new Map();
const THREAD_CACHE_MAX = 30;
function cacheThread(id, entry) {
  threadCache.delete(id);
  threadCache.set(id, entry);
  while (threadCache.size > THREAD_CACHE_MAX) threadCache.delete(threadCache.keys().next().value);
  // IndexedDB にもベストエフォートで残す。リロードでメモリの
  // キャッシュが消えても、前回の内容を即表示できるようにする。
  saveLocalThread(id, entry).catch(() => {});
}
const threadRefreshing = ref(false);
let threadRefreshInFlight = null;
let threadRefreshSeq;
// 会話の読み込みの世代。スレッド画面は新規会話とテンプレートを
// 共用し、状態 (messages / currentStatus / threadLoading) も共用の
// ため、読み込みの途中で別画面・別会話へ移ると、遅れて返った応答
// が遷移先の画面に前の会話の内容を書き込んでしまう。世代は対象が
// 切り替わるたびに進め、取得側は控えた世代と対象IDが今も一致する
// ときだけ結果を画面へ反映する。画面遷移では世代を進めて無効化し、
// 読み込み中表示もその場で解除する (遷移先に残さない)。
let threadLoadSeq = 0;
function invalidateThreadLoad() {
  stopLanding();
  threadLoadSeq += 1;
  threadLoading.value = false;
}
// 削除のインライン確認 (reader のフィード削除と同じ流儀):
// window.confirm は使わず、押した行・操作行の中に確認を展開する。
// 同時に展開するのは1件だけ。
const confirmDeleteId = ref(null);
// 全削除 (一覧の通常会話・翻訳履歴の翻訳) のインライン確認。
// 単体削除の確認とは同時に開かず、開く側が他方を閉じる。
const confirmDeleteAllKind = ref(''); // '' | 'chat' | 'translate'
// 削除済みIDの墓標: 削除前に始まった背景更新が古い一覧で完了しても、
// 消した会話が復活しないようにする。サーバー側の一覧から消えた
// ことが確認できたIDは、その時点で墓標を外す。
const deletedIds = ref(new Set());
const editingTitle = ref(false);
const titleDraft = ref('');
const savingTitle = ref(false);
let pollTimer = null;
// 詳細の取得 (result) が応答待ちの間は、ポーリングから次の取得を
// 重ねて呼ばない。応答が遅いと取得が積み重なって遅くなるため。
const readReported = new Set();
let threadFetchesInFlight = 0;
let pollIntervalMs = 0;
// 会話のポーリング間隔: 返信待ち (pending) は5秒、タイムアウト後は
// 60秒の低頻度。バックエンドはタイムアウト後も24時間は返信を
// 回収し続けるので、画面を開いている間だけ取り直し、返信が
// 届いたら (replied) 通常表示へ切り替える。
const PENDING_POLL_MS = 5000;
const TIMEOUT_POLL_MS = 60_000;
// 一覧の背景更新 (reader と同じ流儀): 一覧を表示している間は
// 60秒間隔で裏で取り直し、しばらく裏に回って戻ってきたときも
// (60秒を超えていたら) その場で取り直す。どちらも画面を
// ブロックせず、実行中にもう一度呼ばれたら同じ Promise を返す。
const LIST_REFRESH_MS = 20_000; // 一覧の定期更新 (表示中のみ)。即時性重視で20秒。
let listPollTimer = null;
let listRefreshInFlight = null;
let listHiddenAt = 0;
// 「見た返信」の記録 (端末ローカルのみ)。null は未読み込み、
// 読み込み済みでキー自体が無かった場合は初回として一覧で初期化する。
const seenMap = ref(null);
const unreadIdSet = computed(() => new Set(unreadIds(requests.value, seenMap.value || {})));
const unreadCount = computed(() => unreadIdSet.value.size);
// 未読の返信があるあいだ、タブ名を「(n) AI｜…」にする (通知は出さない)。
const baseDocTitle = document.title;
watch(unreadCount, (n) => { document.title = tabTitle(baseDocTitle, n); }, { immediate: true });
// 起動時のURLに会話IDがあり、まだログインしていない場合に保持し、
// ログイン完了後にその会話を開くための置き場。URLの画面・選択
// 状態も同じく保持し、ログイン完了後に反映する。
let pendingThreadId = null;
let pendingRoute = null;

// ---- URL (History API) ----
// 画面と選択状態はすべて URL のパスで表す (route.js が読み書き
// の規則)。翻訳は /ai/translate/<from>-<to>[/<engine>[/<key>]]、
// 新しい会話は /ai/new[/<engine>[/<key>]]、
// 会話は /ai/<id>[/<engine>[/<key>]]。画面遷移と会話の開閉は
// 履歴に積み (push)、選択だけの変更はその場で置き換える
// (replace。履歴を汚さない)。
// 現在のURLが指す会話ID (一覧なら null)。
function routeThreadId() {
  return threadIdFromPath(window.location.pathname, BASE_URL);
}

// 現在の URL (パス + 旧クエリ互換) が指す画面・選択状態を読む。
// パスで画面が決まる場合はパスを正とする。パスが土台だけ (画面
// を表さない) 場合は、PR #21 のクエリ形式 (?v= 等) を拾い、
// 直後の syncUrl がパス形式へ置き換える。内部用の ?rv= (新版
// 通知のリロード) も、ここでは無視され syncUrl で取り除かれる。
function readRoute() {
  const path = parseRoutePath(window.location.pathname, BASE_URL);
  const query = parseRouteQuery(window.location.search);
  if (path.threadId) {
    return {
      ...path,
      engine: path.engine || query.engine,
      model: path.model || query.model,
    };
  }
  if (path.view) return path;
  return {
    ...path,
    view: query.view,
    engine: query.engine,
    model: query.model,
    from: query.from,
    to: query.to,
  };
}

// 現在の画面・選択状態が指す URL。
function currentRouteUrl() {
  if (view.value === 'thread' && currentId.value) {
    return buildRouteUrl({
      base: BASE_URL, threadId: currentId.value,
      engine: currentEngine.value, model: groqModel.value,
    });
  }
  if (view.value === 'thread') {
    return buildRouteUrl({
      base: BASE_URL, view: 'new',
      engine: newEngine.value, model: groqModel.value,
    });
  }
  return buildRouteUrl({
    base: BASE_URL, view: 'translate',
    engine: translateEngine.value, model: groqModel.value,
    from: translateSource.value, to: translateTarget.value,
  });
}

// 現在の状態を URL へ写す。未ログイン時は URL を触らない
// (深リンクをログイン完了までそのまま保持するため)。
function syncUrl(push) {
  if (!session.value) return;
  const url = currentRouteUrl();
  if (url === window.location.pathname + window.location.search) return;
  if (push) window.history.pushState(null, '', url);
  else window.history.replaceState(null, '', url);
}

function replaceUrl(url) {
  if (url !== window.location.pathname + window.location.search + window.location.hash) {
    window.history.replaceState(null, '', url);
  }
}

// 選択 (エンジン・モデル・翻訳の言語) の変更は、履歴を汚さず
// URL へ写す。モデルの変更は端末の好み (localStorage) へも
// 同期する (URL が正で、好みは次に URL が無いときの控え)。
watch([newEngine, currentEngine, translateEngine, translateSource, translateTarget], () => {
  // 翻訳の言語が変わったら、モデルが自動の既定のままなら
  // 言語に追随させる (中国語が絡めば Qwen)。明示選択済みは不変。
  if (view.value === 'translate' && !modelExplicit.value) autoTranslateModel();
  syncUrl(false);
});
watch(groqModel, () => {
  // 自動の既定での入れ替えは端末の好みに保存しない。
  if (applyingAutoModel) {
    applyingAutoModel = false;
  } else {
    saveGroqModelPref(groqModel.value);
  }
  syncUrl(false);
});

// URL の選択状態を翻訳パネルへ反映する。無い項目はパネルの既定
// (エンジン Groq・原文は自動検出・訳先は英語) に倒す。モデルは
// URL の指定が最優先で、無いときは自動の既定 (autoTranslateModel)
// に倒す。
function applyTranslateRoute(route) {
  // 旧URLのメール経由指定は Muse（Slack経由）へ倒す (UIから削除済み)。
  translateEngine.value = route.engine === 'Muse' ? 'muse-slack' : (route.engine === 'duet' ? 'groq' : (route.engine || 'groq'));
  translateSource.value = route.from || TRANSLATE_SOURCE_AUTO;
  translateTarget.value = route.to || 'en';
  if (route.model) {
    // URL のモデル指定が最優先で、明示選択として扱う。
    modelExplicit.value = true;
    groqModel.value = route.model;
  } else {
    // モデル未指定なら自動の既定 (中国語が絡めば Qwen)。
    modelExplicit.value = false;
    autoTranslateModel();
  }
}

// URL の選択状態を新規会話へ反映する。エンジンが無いときは
// 端末の好み (前回の選択) に倒す。
function applyNewRoute(route) {
  newEngine.value = route.engine === 'Muse' ? 'muse-slack' : (route.engine || loadEnginePref());
  if (route.model) groqModel.value = route.model;
}

// パスに会話IDが無い URL が指す画面へ移る (起動時・ログイン直後・
// popstate の共通処理)。URL の書き換えは呼び出し側の syncUrl が
// 担う。reloadList=false は「一覧は取得済み」の起動経路用。
async function applyScreenRoute(route, { reloadList = true } = {}) {
  stopPolling();
  invalidateThreadLoad();
  if (route.view === 'groups') {
    // 旧 /ai/groups[/<id>] は依頼へ寄せる: IDがあればそのグループ
    // 会話を、無ければグループ選択の新しい依頼を開く。
    if (route.groupId) await openThread(route.groupId, { push: false, engine: 'group' });
    else { openNew(); newEngine.value = 'group'; }
  } else if (route.view === 'new') {
    openNew();
    applyNewRoute(route);
  } else {
    currentId.value = null;
    currentStatus.value = '';
    currentTitle.value = '';
    messages.value = [];
    view.value = 'translate';
    applyTranslateRoute(route);
    loadTranslateHistory();
    scrollScreenToTop();
  }
}

const year = new Date().getFullYear();
const currentRequest = computed(() => requests.value.find((r) => r.id === currentId.value) || null);
const title = computed(() => {
  const custom = (currentTitle.value || '').trim();
  if (custom) return custom;
  // 翻訳依頼で始めた会話のタイトルは、指示文ではなく原文から取る。
  const forTitle = messages.value.map((m) =>
    m.direction === 'out' ? { ...m, text: extractOriginalText(m.text) } : m);
  return threadTitle(forTitle, currentRequest.value?.created_at);
});
const isPending = computed(() => shouldPoll(currentStatus.value));

// 送信に失敗した会話 (キーは会話ID、新規は NEW_DRAFT_KEY) の、理由と
// 送ろうとした内容。「再送」で同じ内容をもう一度送る。
const failedSends = ref({});
const currentFailedSend = computed(() => failedSends.value[currentId.value || NEW_DRAFT_KEY] || null);
function resendFailed() {
  const f = currentFailedSend.value;
  if (!f || sending.value || !canSendChat.value) return;
  draft.value = f.text;
  attachments.value = f.atts;
  void send();
}

// ---- 未送信キュー (local-first の送信経路) ----
// 送信はキューへ積んで画面を即座に進め、サーバーへの送信・再送は
// 裏の flushOutbox が担う。キューは IndexedDB (ai:db:v1 の meta)
// へベストエフォートで永続化し、リロードを挟んでも送信が消えない。
// メモリ上の ref が実行中の正で、IndexedDB が使えない環境では
// そのままメモリだけで動く (従来と同じ寿命)。
const outboxEntries = ref([]);
const outboxThreadId = (job) => job.kind === 'ask' ? job.tempId : job.id;
const queuedSendsFor = (id) => outboxEntries.value.filter((job) => outboxThreadId(job) === id);
const pendingSendStates = computed(() => new Map(queuedSendsFor(currentId.value).map((job) => [
  messageKey({ ...job, direction: 'out' }), job.attempts ? '再送中' : '送信中',
])));
const awaitingDelivery = computed(() => pendingSendStates.value.size > 0
  || (!!optimisticKey.value && messages.value.some(isOptimisticOut)));
const waitingForReply = computed(() => isPending.value && !threadLoading.value
  && !awaitingDelivery.value && !currentFailedSend.value);

function outboxMessage(job) {
  const msg = { round: job.round, direction: 'out', text: job.text, at: new Date(job.createdAt || Date.now()).toISOString() };
  if (job.attachments?.length) msg.attachments = job.attachments;
  return msg;
}
let outboxLoaded = false;
let outboxLoadPromise = null;
let outboxFlushing = false;
let outboxWakeTimer = null;

function persistOutbox() {
  saveOutbox(outboxEntries.value).catch(() => {});
}

// キューにある分を表示 (会話キャッシュと一覧) へ反映する。
// リロード直後はキャッシュも一覧も空なので、未送信の文が
// 見えないまま残るのを防ぐ。
function seedOutboxEchoes() {
  for (const job of outboxEntries.value) {
    const msg = outboxMessage(job);
    addLocalMessages(outboxThreadId(job), [msg]);
    if (job.kind === 'ask' && !requests.value.some((r) => r.id === job.tempId)) {
      requests.value = [{
        id: job.tempId, engine: normalizeEngine(job.engine), status: 'pending',
        round: job.round, created_at: msg.at, last_activity_at: msg.at,
        title: '', preview: job.text.split('\n')[0].trim().slice(0, 50),
      }, ...requests.value];
    }
  }
}

// 読み込みと新規キュー追加が競合して、書いた依頼を上書きしない。
function ensureOutboxLoaded() {
  if (!outboxLoadPromise) {
    outboxLoadPromise = (async () => {
      try { outboxEntries.value = await loadOutbox(); } catch { outboxEntries.value = []; }
      if (session.value) seedOutboxEchoes();
      outboxLoaded = true;
    })();
  }
  return outboxLoadPromise;
}

// 起動時・ログイン直後の再開。認証が確認できるまではキューを送らない。
async function resumeOutbox() {
  if (!session.value) return;
  await ensureOutboxLoaded();
  void flushOutbox();
  void resumeDeletes();
}

function sendableOutboxEntries() {
  // A blocked Duet job remains queued without preventing other engines from sending.
  return duetAvailable.value ? outboxEntries.value
    : outboxEntries.value.filter((job) => job.engine !== 'duet');
}

function scheduleOutboxWake() {
  if (outboxWakeTimer) { clearTimeout(outboxWakeTimer); outboxWakeTimer = null; }
  if (!canSend.value) return;
  const wait = nextOutboxWakeMs(sendableOutboxEntries());
  if (wait === null) return;
  outboxWakeTimer = setTimeout(() => { outboxWakeTimer = null; void flushOutbox(); }, wait);
}

async function flushOutbox() {
  if (outboxFlushing || !outboxLoaded || !session.value) return;
  nowMs.value = Date.now();
  if (!canSend.value) {
    // 保留中の送信は認証を取り直してから再開する。
    if (!sessionExpired.value && !shareExchanging.value && sessionCheck.value === 'confirmed'
      && dueOutboxEntries(outboxEntries.value).length) retrySessionCheck();
    return;
  }
  const candidate = session.value;
  outboxFlushing = true;
  try {
    while (session.value === candidate) {
      nowMs.value = Date.now();
      if (!canSend.value) break;
      const due = dueOutboxEntries(sendableOutboxEntries());
      if (!due.length) break;
      const action = await processOutboxJob(due[0], candidate);
      if (action === 'stop') break;
    }
  } finally {
    outboxFlushing = false;
    if (session.value && (session.value !== candidate || !canSend.value)) {
      void flushOutbox();
    } else {
      scheduleOutboxWake();
    }
  }
}

async function processOutboxJob(job, candidate) {
  if (job.engine === 'duet' && !duetAvailable.value) return 'stop';
  try {
    const opts = {};
    if (job.engine === 'groq' && job.model) opts.model = job.model;
    if (job.engine === 'duet' && job.kind === 'answer') opts.engine = 'duet';
    if (job.attachments && job.attachments.length) opts.attachments = job.attachments.map((a) => ({ fileId: a.fileId }));
    const data = job.kind === 'ask'
      ? await ask(candidate.token, job.text, job.engine, opts)
      : await answer(candidate.token, job.id, job.text, opts);
    // 受理済みは別セッションへ再送しないが、旧画面へ反映もしない。
    outboxEntries.value = removeOutboxEntry(outboxEntries.value, job.key);
    persistOutbox();
    if (session.value !== candidate) {
      // 会話の切り替えは行わず、依存する続きに確定済みの ID だけ渡す。
      if (job.kind === 'ask') {
        outboxEntries.value = outboxEntries.value.map((j) =>
          j.kind === 'answer' && j.id === job.tempId ? { ...j, id: data.id } : j);
        persistOutbox();
      }
      return 'stop';
    }
    completeOutboxJob(job, data);
    return 'continue';
  } catch (e) {
    if (session.value && session.value !== candidate) {
      // 旧セッションへの拒否を新セッションの失敗として扱わない。
      return 'stop';
    }
    if (e && e.message === 'unauthorized') {
      // 認証拒否は再送しても通らない。楽観表示を巻き戻し、文を
      // 下書きへ戻して送信失敗として残してから、サインイン画面へ
      // 倒す (送れたように見えたまま届かない状態を作らない)。
      failOutboxJob(job, e, false, { authRejected: true });
      handleAuthFailure(e, candidate);
      return 'stop';
    }
    const attempts = (Number(job.attempts) || 0) + 1;
    const tooLong = /too long/i.test(String((e && e.message) || ''));
    if (tooLong || attempts >= OUTBOX_MAX_ATTEMPTS) {
      failOutboxJob(job, e, tooLong);
      return 'continue';
    }
    // 自動再送: 指数バックオフで待ってからもう一度送る。表示は
    // そのまま (送った文は会話に出たまま)。
    outboxEntries.value = updateOutboxEntry(outboxEntries.value, job.key, {
      attempts,
      nextAt: Date.now() + outboxBackoffMs(attempts),
      lastError: String((e && e.message) || e || 'send_failed'),
    });
    persistOutbox();
    scheduleOutboxWake();
    return 'continue';
  }
}

// 送信が通ったときの後始末。ask は仮IDを本物のIDへ付け替える。
function completeOutboxJob(job, data) {
  const engine = normalizeEngine(data.engine || job.engine);
  if (job.kind === 'ask') {
    const realId = data.id;
    if (currentId.value === job.tempId) {
      currentId.value = realId;
      currentStatus.value = data.status;
      currentEngine.value = engine;
    }
    const cached = threadCache.get(job.tempId);
    if (cached) {
      threadCache.delete(job.tempId);
      deleteLocalThread(job.tempId).catch(() => {});
      cacheThread(realId, { ...cached, status: data.status || cached.status, engine });
    }
    requests.value = requests.value.map((r) => (r.id === job.tempId
      ? { ...r, id: realId, engine, status: data.status || r.status }
      : r));
    // 同じ仮ID宛てに積まれた後続の answer も本物のIDへ付け替える。
    if (outboxEntries.value.some((j) => j.kind === 'answer' && j.id === job.tempId)) {
      outboxEntries.value = outboxEntries.value.map((j) => (j.kind === 'answer' && j.id === job.tempId ? { ...j, id: realId } : j));
      persistOutbox();
    }
    if (failedSends.value[job.tempId]) {
      failedSends.value[realId] = failedSends.value[job.tempId];
      delete failedSends.value[job.tempId];
    }
    if (view.value === 'thread' && currentId.value === realId) syncUrl(false);
    if (typeof data.answer === 'string' && data.answer) {
      const round = Number(data.round) || 1;
      addLocalMessages(realId, [{ round, direction: 'in', text: data.answer, at: new Date().toISOString() }]);
      if (currentId.value === realId) currentStatus.value = 'replied';
      noteSentInList(realId, engine, job.text, round, 'replied');
    } else {
      noteSentInList(realId, engine, job.text, Number(data.round) || job.round, data.status || 'pending');
      if (currentId.value === realId) void refreshThread({ replace: true });
    }
    // 送信が通った: 表示中の会話なら「最新へ」と同じ位置へ移す。
    if (currentId.value === realId) void followSentMessage();
    return;
  }
  const id = job.id;
  if (currentId.value === id) currentStatus.value = data.status;
  if (typeof data.answer === 'string' && data.answer) {
    const round = Number(data.round) || job.round;
    addLocalMessages(id, [{ round, direction: 'in', text: data.answer, at: new Date().toISOString() }]);
    if (currentId.value === id) currentStatus.value = 'replied';
    noteSentInList(id, engine, job.text, round, 'replied');
  } else {
    noteSentInList(id, engine, job.text, Number(data.round) || job.round, data.status || 'pending');
    if (currentId.value === id) void refreshThread({ replace: true });
  }
  // 送信が通った: 表示中の会話なら「最新へ」と同じ位置へ移す。
  if (currentId.value === id) void followSentMessage();
}

// 自動再送を諦めたとき。手元の仮表示を外し、文と添付を下書きへ
// 戻して「送信失敗」を出す (従来の送信失敗と同じ見え方)。
function failOutboxJob(job, e, tooLong, { authRejected = false } = {}) {
  outboxEntries.value = removeOutboxEntry(outboxEntries.value, job.key);
  persistOutbox();
  const failKey = job.kind === 'ask' ? job.tempId : job.id;
  removeLocalEcho(failKey, { round: job.round, text: job.text });
  // 落ちた ask を待っていた後続の answer は、もう送れることがない。
  // 同じ会話の失敗としてまとめて諦める。
  if (job.kind === 'ask') {
    const blocked = outboxEntries.value.filter((j) => j.kind === 'answer' && j.id === job.tempId);
    for (const b of blocked) {
      outboxEntries.value = removeOutboxEntry(outboxEntries.value, b.key);
      removeLocalEcho(b.id, { round: b.round, text: b.text });
      if (!draftStore.get(b.id)) draftStore.set(b.id, b.text);
    }
    if (blocked.length) persistOutbox();
  }
  // 認証で拒否された新規依頼はサーバーに存在しない。仮IDの URL
  // ではなく新規画面へ戻し、再ログインでも開ける下書きにする。
  const resetNew = authRejected && job.kind === 'ask';
  const restoreKey = resetNew ? NEW_DRAFT_KEY : failKey;
  const atts = job.attachments || [];
  const rejectedRoute = resetNew && routeThreadId() === failKey;
  if (resetNew && currentId.value === failKey) {
    openNew();
    applyNewRoute({ ...readRoute(), engine: job.engine, model: job.model });
  }
  if (rejectedRoute) {
    replaceUrl(buildRouteUrl({ base: BASE_URL, view: 'new', engine: job.engine, model: job.model }));
    if (!session.value) {
      pendingThreadId = null;
      pendingRoute = readRoute();
    }
  }
  const laterText = resetNew ? (draftStore.get(failKey) || '') : '';
  const restoredText = laterText && laterText !== job.text ? `${job.text}\n\n${laterText}` : job.text;
  if (!draftStore.get(restoreKey)) draftStore.set(restoreKey, restoredText);
  else if (resetNew && !draftStore.get(restoreKey).includes(restoredText)) {
    draftStore.set(restoreKey, `${restoredText}\n\n${draftStore.get(restoreKey)}`);
    if (currentDraftKey() === restoreKey) draft.value = draftStore.get(restoreKey);
  }
  if (atts.length && !attachmentStore.get(restoreKey)) attachmentStore.set(restoreKey, atts);
  if (currentDraftKey() === restoreKey) {
    if (!draft.value) draft.value = restoredText;
    if (!attachments.value.length && atts.length) attachments.value = atts;
  }
  if (resetNew) {
    requests.value = requests.value.filter((r) => r.id !== failKey);
    threadCache.delete(failKey);
    deleteLocalThread(failKey).catch(() => {});
  }
  if (authRejected && !session.value) stashDrafts();
  failedSends.value[restoreKey] = {
    reason: sendErrorReason(e),
    text: draftStore.get(restoreKey),
    atts,
    tooLong: !!tooLong,
  };
}

// 手元だけの仮表示を外す。確定済みの同文を巻き込まないよう、
// 同一の (round, out, text) の最初の1件だけを外す。
function removeLocalEcho(id, msg) {
  const drop = (list) => {
    const idx = (list || []).findIndex((m) =>
      Number(m.round || 1) === Number(msg.round || 1) && m.direction === 'out' && m.text === msg.text);
    if (idx < 0) return list || [];
    return [...list.slice(0, idx), ...list.slice(idx + 1)];
  };
  const cached = id ? threadCache.get(id) : null;
  if (cached) cacheThread(id, { ...cached, messages: drop(cached.messages) });
  if (id === currentId.value) messages.value = drop(messages.value);
}
// 返信待ちの表示 (一覧のカードと会話画面で共通)。経過時間は30秒ごとに
// 更新する。失敗は、この画面で送信に失敗した会話 (会話ID or 新規) の印。
const nowMs = ref(Date.now());
let nowTimer = null;
// セッションの期限が切れているか。ページを開いたまま期限を過ぎると
// session は残ったまま入力欄が出続け、送ってもサーバーに拒否されて
// 仮ID (local-…) の会話だけが手元に残る事故があった。期限切れが
// 分かっている間は送信できないことを画面に出し、入力欄を止める。
const sessionExpired = computed(() => {
  if (!session.value || !session.value.expiresAt) return false;
  const exp = Date.parse(session.value.expiresAt);
  return !Number.isNaN(exp) && exp <= nowMs.value;
});
const canSend = computed(() => !!session.value && !shareExchanging.value && !sessionExpired.value
  && sessionConfirmedAt.value !== null && nowMs.value - sessionConfirmedAt.value < SESSION_CONFIRM_MAX_MS
  && nowMs.value >= sessionConfirmedAt.value);
const canSendChat = computed(() => canSend.value
  && (effectiveEngine.value !== 'duet' || duetAvailable.value)
  && (effectiveEngine.value !== 'group' || groupAvailable.value));
const sendCheckText = computed(() => {
  if (canSend.value || sessionExpired.value) return '';
  if (shareExchanging.value) return 'ログイン状態を更新しています。';
  if (sessionCheck.value === 'checking') return 'ログイン状態を確認しています。';
  if (sessionCheck.value === 'failed') return 'ログイン状態を確認できませんでした。通信を確認して、もう一度お試しください。';
  return '送信するにはログイン状態を再確認してください。';
});
function retrySessionCheck() {
  if (!session.value || shareExchanging.value) return;
  nowMs.value = Date.now();
  if (sessionExpired.value) return;
  resetSessionCheck();
  void loadList({ background: true });
}
function waitChip(r) {
  if (r.engine === 'group') return { kind: 'replied', label: 'グループ' };
  return waitStatus({
    status: r.status,
    since: r.last_activity_at || r.created_at,
    now: nowMs.value,
    failed: !!failedSends.value[r.id],
  });
}
const threadWaitChip = computed(() => {
  if (!currentId.value || !currentStatus.value || awaitingDelivery.value) return null;
  const outs = messages.value.filter((m) => m.direction === 'out' && m.at);
  const since = outs.length ? outs[outs.length - 1].at : (currentRequest.value?.last_activity_at || '');
  return waitStatus({
    status: currentStatus.value,
    since,
    now: nowMs.value,
    failed: !!failedSends.value[currentId.value],
  });
});
// 会話メーター (文脈量・累計コスト・経過時間)。表示のみで、
// 自動で止めたりはしない。トークン数は本文からの推定。
const threadMeter = computed(() => buildMeter({
  messages: messages.value,
  draft: draft.value,
  engine: effectiveEngine.value,
  groqModel: groqModel.value,
  startedAt: currentRequest.value?.created_at || '',
  now: nowMs.value,
}));
// 返信の Markdown 描画 (marked + DOMPurify) は重いので、メッセージ
// ごとに一度だけ行う。mergeMessages が内容の変わらないメッセージの
// オブジェクトを使い回すため、ポーリングのたびの再計算でも変わって
// いない返信の描画はやり直さない。
const replyHtmlCache = new WeakMap();
function renderReplyHtml(m) {
  let html = replyHtmlCache.get(m);
  if (html === undefined) {
    html = renderMarkdown(m.text);
    replyHtmlCache.set(m, html);
  }
  return html;
}
// 返信 (受信側) だけ Markdown として描くための HTML を用意する。
// 送信文は従来どおりプレーンテキストのまま (html は null) で、
// 翻訳依頼の送信文は指示を取り除いて原文だけを表示する。
// key は index ではなくメッセージの安定キー。位置で紐付けると
// ポーリングのたびに全行を描き直すため、内容で紐付ける。
const displayMessages = computed(() =>
  withDateSeparators(messages.value.map((m) => {
    const key = messageKey(m);
    return {
      ...m,
      key,
      sendState: pendingSendStates.value.get(key) || (isOptimisticOut(m) ? '送信中' : ''),
      text: m.direction === 'out' ? extractOriginalText(m.text) : m.text,
      html: m.direction === 'in' ? renderReplyHtml(m) : null,
    };
  })),
);

// 返信の本文をコピーする。コピーできたら、そのボタンを少しの間
// 「コピーしました」にする。clipboard が使えない環境では選択コピーに頼る。
const copiedIndex = ref(-1);
let copiedTimer = null;
async function copyReply(m, i) {
  const text = String(m.text || '');
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(ta);
  }
  if (!ok) return;
  copiedIndex.value = i;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copiedIndex.value = -1; }, 1500);
}

function adoptSession(data, role) {
  const s = { token: data.sessionToken, role: role || data.role || 'owner', expiresAt: data.expiresAt || null };
  saveSession(s);
  resetSessionCheck();
  session.value = s;
  confirmSession(session.value, sessionCheckEpoch);
  seenMap.value = loadSeen();
}

async function onCredential(response) {
  signingIn.value = true;
  bootError.value = '';
  try {
    const data = await exchangeSession(response.credential);
    adoptSession(data);
    // 深リンクで来てログインした場合は、その会話を直接開く。
    // それ以外は、保持していた URL の画面・選択状態を反映する。
    const id = pendingThreadId || routeThreadId();
    const route = pendingRoute || readRoute();
    pendingThreadId = null;
    pendingRoute = null;
    if (id) {
      // 深リンク: 一覧の取得 (遅いことがある) を待たず、端末の
      // 保存分から会話を先に開く。一覧と未送信キューは背景で処理。
      if (route.model) groqModel.value = route.model;
      const opening = openThread(id, { push: false });
      void resumeOutbox();
      void loadList();
      await opening;
    } else {
      // 一覧の取得を待つ間に、利用者が先にタブや会話を押すことがある。
      // 画面遷移は必ず threadLoadSeq を進めるので、取得前後で値が
      // 変わっていたら、起動時の URL を上書きせず利用者の操作を残す。
      const navSeq = threadLoadSeq;
      await loadList();
      void resumeOutbox();
      if (threadLoadSeq !== navSeq) return;
      await applyScreenRoute(route, { reloadList: false });
      syncUrl(false);
    }
  } catch (e) {
    bootError.value = 'ログインに失敗しました。このアプリは本人のGoogleアカウントでのみ利用できます。';
  } finally {
    signingIn.value = false;
  }
}

// ログイン直後に、開かれた URL が指す画面へ入る (深リンクの
// 会話があればそれを直接開く)。
async function applyInitialRoute(route, threadId) {
  if (threadId) {
    if (route.model) groqModel.value = route.model;
    await openThread(threadId, { push: false });
  } else {
    await applyScreenRoute(route, { reloadList: false });
    syncUrl(false);
  }
}

function clearIssuedShareLink() {
  confirmIssueShareLink.value = false;
  issuedShareLink.value = '';
  issuedShareLinkExpiresAt.value = '';
  shareLinkError.value = '';
  shareLinkCopied.value = false;
}

// 一時アクセスリンク (#share=<token>) で開かれたときの交換
// (reader と同じ流儀)。token を URL・履歴に残さないよう、交換の
// 前にハッシュだけを replaceState で消し、開かれたパスは保つ。
// 成功したら共有セッションとして保存して開かれた画面へ入り、
// 失敗したら共通の文言を出す。既存セッションがある場合は、
// 有効なリンクでは共有セッションに置き換わり、無効なリンクでは
// 既存セッションを維持したまま閲覧できる。
async function handleShareLogin(shareToken) {
  const existingSession = session.value || loadSession();
  const route = readRoute();
  const threadId = routeThreadId();
  replaceUrl(window.location.pathname + window.location.search);
  shareExchanging.value = true;
  bootError.value = '';
  pendingThreadId = null;
  pendingRoute = null;
  clearIssuedShareLink();
  try {
    if (!shareToken) throw new Error('unauthorized');
    const data = await shareLogin(shareToken);
    if (!data || typeof data.sessionToken !== 'string' || !data.sessionToken) {
      throw new Error('unauthorized');
    }
    resetGroqClient();
    adoptSession(data, 'share');
    if (threadId) {
      // 深リンク: 一覧の取得 (遅いことがある) を待たず、端末の
      // 保存分から会話を先に開く。一覧と未送信キューは背景で処理。
      const opening = applyInitialRoute(route, threadId);
      void resumeOutbox();
      void loadList();
      await opening;
      return;
    }
    const navSeq = threadLoadSeq;
    await loadList();
    void resumeOutbox();
    if (!session.value || threadLoadSeq !== navSeq) return;
    await applyInitialRoute(route, threadId);
  } catch {
    bootError.value = 'この一時アクセスリンクは無効か、期限切れです。発行者に新しいリンクを依頼してください。';
    if (existingSession) {
      session.value = existingSession;
      seenMap.value = loadSeen();
      await loadList();
      if (session.value) await applyInitialRoute(route, threadId);
    } else {
      clearSession();
      session.value = null;
      requests.value = [];
      listLoadedOnce.value = false;
      threadCache.clear();
      clearLocalThreads().catch(() => {});
      clearLocalList().catch(() => {});
      resetGroqClient();
      stopPolling();
      stopTranslatePolling();
      view.value = 'translate';
      currentId.value = null;
      currentStatus.value = '';
      currentTitle.value = '';
      messages.value = [];
      // 開かれたパスは保ち、Googleログイン後にその画面へ入る。
      pendingThreadId = threadId;
      pendingRoute = route;
      nextTick(renderSigninButton);
    }
  } finally {
    shareExchanging.value = false;
    if (session.value) void resumeOutbox();
  }
}

function onHashChange() {
  const shareToken = parseShareTokenHash(window.location.hash);
  if (shareToken !== null) handleShareLogin(shareToken);
}

// 一時アクセスリンクを発行して表示する (ログイン済みの所有者用)。
// 有効期限は発行から30日で、再発行すると以前のリンクは無効に
// なる (サーバー側の仕様)。
async function onIssueShareLink() {
  if (!session.value || session.value.role !== 'owner' || issuingShareLink.value) return;
  issuingShareLink.value = true;
  shareLinkError.value = '';
  shareLinkCopied.value = false;
  try {
    const data = await issueShareLink(session.value.token);
    if (!data || typeof data.shareToken !== 'string' || !data.shareToken) {
      throw new Error('api_error');
    }
    issuedShareLink.value = `${window.location.origin}${appBase}#share=${encodeURIComponent(data.shareToken)}`;
    issuedShareLinkExpiresAt.value = data.expiresAt || '';
    confirmIssueShareLink.value = false;
  } catch (e) {
    if (!handleAuthFailure(e)) {
      shareLinkError.value = `リンクを発行できませんでした（${e && e.message ? e.message : 'error'}）。`;
    }
  } finally {
    issuingShareLink.value = false;
  }
}

async function copyIssuedShareLink() {
  if (!issuedShareLink.value) return;
  try {
    await navigator.clipboard.writeText(issuedShareLink.value);
    shareLinkCopied.value = true;
    shareLinkError.value = '';
  } catch {
    // Clipboard API が使えない環境では、選択して execCommand の
    // 二段構えにする (他アプリと共通)。
    let copied = false;
    if (shareLinkInputEl.value) {
      shareLinkInputEl.value.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
    }
    shareLinkCopied.value = copied;
    shareLinkError.value = copied
      ? ''
      : 'コピーできませんでした。URLを長押ししてコピーしてください。';
  }
}

function renderSigninButton() {
  const render = () => {
    if (!window.google) {
      googleScriptError.value = true;
      return;
    }
    googleScriptError.value = false;
    if (!signinEl.value) {
      nextTick(render);
      return;
    }
    window.google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: onCredential });
    window.google.accounts.id.renderButton(signinEl.value, {
      theme: 'outline',
      size: 'large',
      text: 'signin_with',
      shape: 'pill',
    });
  };
  if (window.google) render();
  else if (document.readyState === 'complete') render();
  else window.addEventListener('load', render, { once: true });
}

function handleAuthFailure(e, candidate = session.value) {
  if (e && e.message === 'unauthorized') {
    // 古い通信の拒否で、再ログインで取得したセッションを消さない。
    if (!candidate || session.value !== candidate) return true;
    pendingThreadId = routeThreadId();
    pendingRoute = readRoute();
    stashDrafts();
    resetSessionCheck();
    invalidateThreadLoad();
    clearSession();
    session.value = null;
    requests.value = [];
    listLoadedOnce.value = false;
    threadCache.clear();
    clearLocalThreads().catch(() => {});
    clearLocalList().catch(() => {});
    resetGroqClient();
    clearIssuedShareLink();
    view.value = 'translate';
    stopPolling();
    stopTranslatePolling();
    bootError.value = 'ログインの有効期限が切れました。もう一度ログインしてください。';
    nextTick(renderSigninButton);
    return true;
  }
  return false;
}

function signOut() {
  // 期限切れから案内どおりログアウトした場合も、下書きと開いていた画面を守る。
  nowMs.value = Date.now();
  const expired = sessionExpired.value;
  if (expired) {
    handleAuthFailure(new Error('unauthorized'));
    return;
  }
  resetSessionCheck();
  clearSession();
  clearDrafts();
  draftStore.clear();
  draft.value = '';
  clearIssuedShareLink();
  invalidateThreadLoad();
  session.value = null;
  requests.value = [];
  listLoadedOnce.value = false;
  threadCache.clear();
  prefetchedMarkers = new Map();
  clearLocalThreads().catch(() => {});
  clearLocalList().catch(() => {});
  resetGroqClient();
  view.value = 'translate';
  currentId.value = null;
  currentTitle.value = '';
  messages.value = [];
  pendingThreadId = null;
  pendingRoute = null;
  stopPolling();
  stopTranslatePolling();
  replaceUrl(appBase);
  if (window.google) window.google.accounts.id.disableAutoSelect();
  nextTick(renderSigninButton);
}

// 取得した一覧を画面と「見た返信」の記録へ反映する。初回だけは、
// その時点で既に返信が付いている会話を見た扱いにして初期化する。
function applyList(data) {
  const localTemps = requests.value.filter((r) => isTempId(r.id));
  const server = normalizeRequests(data.requests);
  if (deletedIds.value.size > 0) {
    // 墓標がある間は、サーバーがまだ返している (=削除前の古い応答の
    // 可能性がある) IDだけを除外して表示する。サーバーの一覧から
    // 消えたIDは削除が確定したので墓標を外す。
    const serverIds = new Set(server.map((r) => r.id));
    deletedIds.value = new Set([...deletedIds.value].filter((id) => serverIds.has(id)));
    requests.value = server.filter((r) => !deletedIds.value.has(r.id));
  } else {
    requests.value = server;
  }
  // 送信中の仮会話 (仮ID) はサーバーの一覧にまだ無い。取り直しで
  // 消さないよう、手元の分を先頭に残す (本物のIDへ付け替わるまで)。
  if (localTemps.length) {
    const keep = localTemps.filter((t) => !requests.value.some((r) => r.id === t.id));
    if (keep.length) requests.value = [...keep, ...requests.value];
  }
  // 端末にもベストエフォートで残す (local-first PR3)。次回の起動で
  // サーバーの応答を待たずにこの一覧を即表示できるようにする。
  saveLocalList(requests.value).catch(() => {});
  if (seenMap.value === null) {
    seenMap.value = seedSeen(requests.value);
    saveSeen(seenMap.value);
  } else {
    seenMap.value = pruneSeen(seenMap.value, requests.value);
    saveSeen(seenMap.value);
  }
  // 未読の新着マークが付いた会話は、この時点で本文を裏取得して
  // キャッシュに載せる。クリック時に古い内容しか出ず、あとから
  // 新着が届く待ち時間をなくすため。
  prefetchUnreadReplies();
}

// 未読を検出して取得に回した印 (id -> marker)。同じ印は取り直さず、
// 新しい返信で印が変わったら取り直す。取得に失敗したら印を外し、
// 次の一覧更新で再度試す。
let prefetchedMarkers = new Map();

function prefetchUnreadReplies() {
  const candidate = session.value;
  if (!candidate) return;
  prefetchedMarkers = prunePrefetchMarkers(prefetchedMarkers, requests.value);
  const targets = prefetchTargets(requests.value, seenMap.value || {}, prefetchedMarkers, currentId.value);
  for (const t of targets) {
    if (isTempId(t.id) || t.engine === 'group') continue;
    prefetchedMarkers.set(t.id, t.marker);
    void prefetchThread(candidate, t);
  }
}

async function prefetchThread(candidate, target) {
  try {
    // 一覧で未読が付いた = サーバー側は返信を保持済み。保存済みの
    // 内容だけを速く取る (collect=false): 返信取り込みを待つ重い
    // 読み出しは開いたときの詳細側に任せ、ここは軽く済ませる。
    const data = await result(candidate.token, target.id, { collect: false });
    if (session.value !== candidate) return;
    // 取得中にその会話が開かれていたら、画面への反映は詳細側の
    // 取得に任せる (ここではキャッシュを触らない)。
    if (view.value === 'thread' && currentId.value === target.id) return;
    const cached = threadCache.get(target.id);
    const merged = cached
      ? mergeMessages(cached.messages, data.messages)
      : mergeMessages([], data.messages);
    cacheThread(target.id, {
      messages: merged,
      status: data.status || (cached && cached.status) || '',
      title: (typeof data.title === 'string' && data.title) || (cached && cached.title) || '',
      engine: normalizeEngine(data.engine || (cached && cached.engine) || target.engine),
    });
  } catch (e) {
    // 失敗した分は印を外して次の一覧更新で取り直す。認証切れだけは
    // 従来どおりサインイン画面へ倒す。
    prefetchedMarkers.delete(target.id);
    handleAuthFailure(e, candidate);
  }
}

// background=true は定期取得・復帰時の背景更新用: 読み込み表示や
// エラー表示で画面をちらつかせず、失敗したら前回の一覧を残す
// (認証切れだけは従来どおりサインイン画面へ倒す)。
async function loadList({ background = false } = {}) {
  const candidate = session.value;
  if (!candidate) return false;
  const epoch = sessionCheckEpoch;
  // 一度でも一覧を取得できたら、以降の取得 (一覧への遷移・タブ切替・
  // 戻る) は背景更新と同じ扱いにする。読み込み表示は本当の初回だけで、
  // 既存の一覧は表示したまま中身を差し替え、失敗しても前回の一覧を残す。
  if (listLoadedOnce.value) background = true;
  if (!background) {
    listLoading.value = true;
    listError.value = '';
  }
  try {
    const data = await listRequests(candidate.token);
    if (session.value !== candidate || sessionCheckEpoch !== epoch) return false;
    if (data?.ok !== true || !Array.isArray(data.requests)) throw new Error('api_error');
    duetSession.value = data.capabilities?.duet === true ? candidate : null;
    groupSession.value = data.capabilities?.groupChat === true ? candidate : null;
    applyList(data);
    confirmSession(candidate, epoch);
    listLoadedOnce.value = true;
    return true;
  } catch (e) {
    if (session.value !== candidate || sessionCheckEpoch !== epoch || handleAuthFailure(e, candidate)) return false;
    sessionCheck.value = 'failed';
    sessionConfirmedAt.value = null;
    duetSession.value = null;
    groupSession.value = null;
    if (!background) listError.value = '会話一覧を取得できませんでした。';
    return false;
  } finally {
    if (!background) listLoading.value = false;
  }
}

// 背景更新の多重実行防止 (reader の refreshInBackground と同じ形)。
function refreshListInBackground() {
  if (listRefreshInFlight) return listRefreshInFlight;
  listRefreshing.value = true;
  const run = loadList({ background: true });
  listRefreshInFlight = run;
  const clear = () => {
    if (listRefreshInFlight === run) {
      listRefreshInFlight = null;
      listRefreshing.value = false;
    }
  };
  run.then(clear, clear);
  return run;
}

// 詳細の背景更新の多重実行防止 (一覧側と同じ形)。詳細ポーリングと
// 同じ取得処理を即時実行するだけで、読み込み表示は出さない。
function refreshThreadInBackground() {
  if (threadRefreshInFlight && threadRefreshSeq === threadLoadSeq) return threadRefreshInFlight;
  threadRefreshSeq = threadLoadSeq;
  threadRefreshing.value = true;
  const run = refreshThread();
  threadRefreshInFlight = run;
  const clear = () => {
    if (threadRefreshInFlight === run) {
      threadRefreshInFlight = null;
      threadRefreshing.value = false;
    }
  };
  run.then(clear, clear);
  return run;
}

// 一覧の表示行: 絞り込み後、最終更新の日付でグルーピングする
// (今日 / 昨日 / 過去7日 / それ以前)。ラベル行と依頼行が交互に並ぶ。
function dateGroupLabel(iso, now = new Date()) {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return 'それ以前';
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(t)) / 86_400_000);
  if (days <= 0) return '今日';
  if (days === 1) return '昨日';
  if (days <= 7) return '過去7日';
  return 'それ以前';
}
// 返信を「> 」付きで入力欄へ引用する (長い返信は先頭の一部だけ)。
const QUOTE_MAX = 300;
function quoteReply(m) {
  const text = String(m.text || '').trim();
  const cut = text.length > QUOTE_MAX ? text.slice(0, QUOTE_MAX) + '…' : text;
  const quoted = cut.split('\n').map((l) => '> ' + l).join('\n');
  const base = draft.value ? draft.value.replace(/\s+$/, '') + '\n\n' : '';
  draft.value = base + quoted + '\n\n';
  void nextTick(() => {
    const el = document.querySelector('.composer textarea');
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });
}
const filteredRequests = computed(() => {
  const q = listQuery.value.trim().toLowerCase();
  if (!q) return requests.value;
  return requests.value.filter((r) => bodyHitIds.value.has(r.id) || `${displayTitle(r)} ${r.preview || ''}`.toLowerCase().includes(q));
});
watch(listQuery, (value) => {
  const q = value.trim();
  const seq = ++bodySearchSeq;
  if (bodySearchTimer) clearTimeout(bodySearchTimer);
  if (!q || !session.value) {
    bodyHitIds.value = new Set();
    return;
  }
  bodySearchTimer = setTimeout(async () => {
    try {
      const data = await searchRequests(session.value.token, q);
      if (seq !== bodySearchSeq || !data || !Array.isArray(data.requests)) return;
      bodyHitIds.value = new Set(data.requests.map((r) => r.id));
    } catch (e) {
      // 検索が使えない (ai-gas 未対応・通信失敗) ときは端末内の絞り込みだけにする
      if (seq === bodySearchSeq) bodyHitIds.value = new Set();
    }
  }, 400);
});
// 日付グループの折りたたみ (ラベルを押して開閉。検索中は全部開く)。
const collapsedGroups = ref(new Set());
function toggleGroup(label) {
  const next = new Set(collapsedGroups.value);
  if (next.has(label)) next.delete(label); else next.add(label);
  collapsedGroups.value = next;
}
const listRows = computed(() => {
  const rows = [];
  let last = '';
  const searching = listQuery.value.trim() !== '';
  for (const r of filteredRequests.value) {
    const label = dateGroupLabel(r.last_activity_at || r.created_at);
    if (label !== last) {
      rows.push({ type: 'label', key: `label-${label}`, label, collapsed: !searching && collapsedGroups.value.has(label) });
      last = label;
    }
    if (!searching && collapsedGroups.value.has(label)) continue;
    rows.push({ type: 'item', key: r.id, r });
  }
  return rows;
});

// 2ペイン表示中か (依頼タブ かつ デスクトップ幅)。
const twoPane = computed(() => isWide.value && view.value === 'thread');
// サイドバー表示 (PC) かドロワー (スマホ) か。一覧の中身の見せ方が共通。
const sideStyled = computed(() => twoPane.value || drawerOpen.value);
// 2ペインのサイドバーの更新: 一覧と、開いている会話をまとめて取り直す。
// ヘッダーの更新ボタンと同じく、手動操作だけ結果を知らせる
// (定期取得・背景更新では表示を変えない)。
const sidebarRefreshState = ref('idle');
const sidebarRefreshIcon = computed(() => ({ pending: '…', success: '✓', failure: '!' })[sidebarRefreshState.value] || '⟳');
const sidebarRefreshAnnouncement = computed(() => ({
  pending: '更新中…',
  success: '更新しました',
  failure: manualRefreshFailed,
})[sidebarRefreshState.value] || '');
let sidebarRefreshAttempt = 0;
let sidebarRefreshTimer;

function resetSidebarRefresh() {
  sidebarRefreshAttempt += 1;
  clearTimeout(sidebarRefreshTimer);
  sidebarRefreshState.value = 'idle';
}
watch([view, currentId, session], resetSidebarRefresh);

async function onSidebarRefresh() {
  if (!session.value || sidebarRefreshState.value === 'pending') return;
  const id = view.value === 'thread' ? currentId.value : null;
  resetSidebarRefresh();
  const attempt = sidebarRefreshAttempt;
  sidebarRefreshState.value = 'pending';
  const jobs = [refreshListInBackground()];
  if (id) jobs.push(refreshThreadInBackground());
  const [list, thread] = await Promise.allSettled(jobs);
  if (attempt !== sidebarRefreshAttempt) return;
  const ok = list.status === 'fulfilled' && list.value === true
    && (!id || (thread.status === 'fulfilled' && thread.value && thread.value.ok && !isTempId(id)));
  sidebarRefreshState.value = ok ? 'success' : 'failure';
  sidebarRefreshTimer = setTimeout(resetSidebarRefresh, ok ? 1800 : 4500);
}

// ヘッダーのタブの選択状態。
// 依頼タブは、依頼の一覧・開いている会話・新しい依頼のすべてを指す。
const activeTab = computed(() => (view.value === 'thread' ? 'requests' : view.value));

// タブの切り替えは履歴に積む (push)。会話から離れるときは URL も
// その画面のものへ進め、再読み込みで会話が開き直さないようにする。
function goTab(tab) {
  if (tab === 'translate') {
    openTranslate();
    syncUrl(true);
  } else if (view.value !== 'thread') {
    // 依頼タブ: 翻訳からは「新しい依頼」へ。依頼の中にいるときは何もしない。
    backToList();
  }
}

// 一覧の「新しい依頼」ボタン。
function goNewRequest() {
  stopPolling();
  openNew();
  syncUrl(true);
}

// 手動操作だけ結果を知らせる。定期取得では表示を変えない。
const manualRefreshState = ref('idle');
const manualRefreshFailed = '更新できませんでした';
const manualRefreshIcon = computed(() => ({ pending: '…', success: '✓', failure: '!' })[manualRefreshState.value] || '⟳');
const manualRefreshAnnouncement = computed(() => ({
  pending: '更新中…',
  success: '更新しました',
  failure: manualRefreshFailed,
})[manualRefreshState.value] || '');
let manualRefreshAttempt = 0;
let manualRefreshTimer;

function resetManualRefresh() {
  manualRefreshAttempt += 1;
  clearTimeout(manualRefreshTimer);
  manualRefreshState.value = 'idle';
}
watch([view, currentId, session], resetManualRefresh);

async function onManualRefresh() {
  const id = currentId.value;
  if (!session.value || !id || manualRefreshState.value === 'pending') return;
  resetManualRefresh();
  const attempt = manualRefreshAttempt;
  manualRefreshState.value = 'pending';
  const [list, thread] = await Promise.allSettled([
    refreshListInBackground(), refreshThreadInBackground(),
  ]);
  if (attempt !== manualRefreshAttempt) return;
  const ok = list.status === 'fulfilled' && list.value === true
    && thread.status === 'fulfilled' && thread.value.ok && !isTempId(id);
  manualRefreshState.value = ok ? 'success' : 'failure';
  manualRefreshTimer = setTimeout(resetManualRefresh, ok ? 1800 : 4500);
}

function startListPolling() {
  if (listPollTimer) return;
  listPollTimer = setInterval(() => {
    if (document.visibilityState !== 'hidden') refreshListInBackground();
  }, LIST_REFRESH_MS);
}

function stopListPolling() {
  if (listPollTimer) {
    clearInterval(listPollTimer);
    listPollTimer = null;
  }
}

// 一覧を表示している間だけ定期取得する (詳細側のポーリングとは別系統)。
function syncListPolling() {
  // 2ペインでは会話を開いている間も、左の一覧を60秒ごとに更新する。
  if (session.value && view.value === 'thread') startListPolling();
  else stopListPolling();
}

watch([session, view, isWide], syncListPolling);
watch([isWide, view], () => {
  if (isWide.value || view.value === 'translate') drawerOpen.value = false;
});

// 新しい版が配信されていたら知らせる。ホーム画面のアプリでは
// 開いた時点の JS が保持され続けるため、起動時と前面復帰の
// ときに、間隔を空けて配信中の HTML と見比べる (versionCheck)。
const updateAvailable = ref(false);
let lastVersionCheckAt = 0;
const VERSION_CHECK_INTERVAL_MS = 5 * 60_000;

async function maybeCheckForNewVersion() {
  if (updateAvailable.value) return;
  const now = Date.now();
  if (now - lastVersionCheckAt < VERSION_CHECK_INTERVAL_MS) return;
  lastVersionCheckAt = now;
  if (await detectNewVersion()) updateAvailable.value = true;
}

// その場で最新版へ読み直す。クエリに時刻を付けて遷移し、
// キャッシュに残った古い HTML を確実に避ける。再読み込みで
// 入力中の文が消えないよう、先に下書きを退避する (lib/draft.js)。
function applyAppUpdate() {
  stashDrafts();
  window.location.replace(buildReloadUrl());
}

// 入力中の下書き (翻訳の原文・会話の入力文) を sessionStorage へ
// 退避する。再読み込み (新版バナーの更新・通常の再読み込み) の
// 直前に呼び、起動時に restoreDrafts で一度だけ戻す。言語・
// エンジン・モデルは URL にあるため退避の対象にしない。
function stashDrafts() {
  const convDrafts = Object.fromEntries(draftStore);
  if (draft.value) convDrafts[currentDraftKey()] = draft.value;
  else delete convDrafts[currentDraftKey()];
  saveDrafts({
    translateInput: translateInput.value,
    draft: draft.value,
    convDrafts,
    path: window.location.pathname,
  });
}

// 退避済みの下書きを復元する。退避したときと同じパスでの
// 再読み込みのときだけ戻し (退避データは取り出し時点で消える)、
// 退避が無ければ何もしない (通常起動で前回の文は出ない)。
function restoreDrafts() {
  const saved = takeDrafts();
  if (!saved) return;
  const samePath = !saved.path || saved.path === window.location.pathname;
  if (samePath && saved.translateInput) translateInput.value = saved.translateInput;
  if (saved.convDrafts) {
    for (const [k, v] of Object.entries(saved.convDrafts)) draftStore.set(k, v);
    // 起動直後は会話が未選択なので、新しい依頼の下書きだけ入力欄へ。
    // 会話の下書きは、その会話を開いたときに watch が戻す。
    draft.value = draftStore.get(NEW_DRAFT_KEY) || '';
  } else if (samePath && saved.draft) draft.value = saved.draft;
}

// 通常の再読み込みでも下書きが戻るよう、ページを離れる直前に
// 退避する。送信が完了した文は入力欄が空になっているため、
// 退避側も空で上書きされ (キーが消え) 残らない。
function onBeforeUnload() {
  if (session.value) stashDrafts();
}

// しばらく裏に回って戻ってきたら、その場で背景更新する (reader と
// 同じ流儀)。裏にいる間はタイマー側も取得しない。
function onVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    listHiddenAt = Date.now();
    return;
  }
  maybeCheckForNewVersion();
  nowMs.value = Date.now();
  if (session.value && listHiddenAt && nowMs.value - listHiddenAt > 5000) {
    retrySessionCheck();
  } else if (session.value) {
    void flushOutbox();
    // 起動時 (resumeOutbox) だけでなく、フォアグラウンド復帰時にも
    // 未完了の削除キューの再送を再開する。
    void resumeDeletes();
  }
  listHiddenAt = 0;
}

function openNew() {
  drawerOpen.value = false;
  invalidateThreadLoad();
  currentId.value = null;
  currentStatus.value = '';
  currentTitle.value = '';
  currentEngine.value = 'Muse';
  messages.value = [];
  threadError.value = '';
  editingTitle.value = false;
  confirmDeleteId.value = null;
  view.value = 'thread';
  scrollScreenToTop();
}

// ---- 固定レイアウト ----
// 会話画面ではページ全体を動かさず、左の一覧 (.req-sidebar) と右のメッセージ欄
// (.messages) だけがそれぞれスクロールする (muse.ai と同じ形)。入力欄は常に
// 画面下に固定される。CSS は html.fixed-shell が受け持ち、ここでは
//  - そのクラスの付け外し
//  - iOS のキーボード表示で見える高さが縮んだときの高さの追従
//  - スクロール位置の扱い (window ではなくメッセージ欄)
// を行う。
const fixedShell = computed(() => !!session.value && view.value === 'thread');

function syncViewportHeight() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const vv = window.visualViewport;
  if (!fixedShell.value || !vv) { root.style.removeProperty('--app-h'); return; }
  root.style.setProperty('--app-h', `${Math.round(vv.height)}px`);
  // iOS はキーボードを出すと見た目の窓をずらすことがある。ページ自体は
  // 動かさない作りなので、ずれていたら先頭へ戻す。
  if (vv.offsetTop > 0 && window.scrollTo) window.scrollTo(0, 0);
}

watch(fixedShell, (on) => {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('fixed-shell', on);
  syncViewportHeight();
}, { immediate: true });

function messagesEl() {
  return document.querySelector('.thread-screen .messages');
}

// After the initial load of a thread, land on the latest message
// (chat-style). openThread calls this for landing, and a send calls it
// (via scrollToLatest) right when the message is sent. Polling
// refreshes keep the current scroll position untouched.
function pinToLatest() {
  const el = messagesEl();
  if (el) el.scrollTop = el.scrollHeight;
}

// 最新付近にいるか。新しい返信が来たとき、最下部付近にいる場合だけ
// 自動で追従し、離れて読んでいる場合は動かさず「最新へ」を出す。
const atLatest = ref(true);
function updateAtLatest() {
  if (view.value !== 'thread') return;
  // 最新のメッセージが入力欄の上に見えていれば「最新にいる」。
  const bubbles = document.querySelectorAll('.messages .bubble');
  const last = bubbles[bubbles.length - 1];
  if (last) {
    const composerEl = document.querySelector('.composer');
    const limit = composerEl ? composerEl.getBoundingClientRect().top : window.innerHeight;
    atLatest.value = last.getBoundingClientRect().bottom <= limit + 24;
    return;
  }
  atLatest.value = true;
}

// 画面遷移では前の画面のスクロール位置を持ち越さない。
function scrollScreenToTop() {
  void nextTick(() => {
    if (typeof window !== 'undefined' && window.scrollTo) window.scrollTo({ top: 0, behavior: 'auto' });
  });
}

// 入力欄は内容に合わせて伸ばし、上限を超えた分だけ内部スクロールにする。
function resizeComposer() {
  const el = composerTextareaEl.value;
  if (!el || typeof el.scrollHeight !== 'number') return;
  el.style.height = 'auto';
  if (!el.scrollHeight) { el.style.height = ''; return; }
  const max = Math.min(200, Math.round((window.innerHeight || 600) * 0.4));
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
  el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
}

async function scrollToLatest() {
  await nextTick();
  pinToLatest();
  atLatest.value = true;
}

// 自分の送信では、「最新へ」を押したのと同じ位置へ移す (送った文が
// 見える状態にする)。送信直後の仮表示の時点で呼び、サーバーの受付は
// 待たない。失敗で文が消えるときは文が入力欄へ戻るので、表示位置は
// そのままにする。受信だけの更新では呼ばれない。
async function followSentMessage() {
  if (view.value !== 'thread') return;
  const seq = threadLoadSeq;
  const id = currentId.value;
  const candidate = session.value;
  await nextTick();
  if (session.value !== candidate || seq !== threadLoadSeq || currentId.value !== id || view.value !== 'thread') return;
  pinToLatest();
  updateAtLatest();
  // キーボードの開閉や送信後の取り直しで表示範囲が変わっても、
  // 自分でスクロールを始めるまでは短時間だけ最新位置を保つ。
  holdLanding(seq, { sent: true });
}

// 会話を開いた直後の着地位置を安定させる。画像・フォント・読み込み表示の
// 差し替え・背景の取り直しで高さが後から変わるため、1回スクロールした
// だけでは最新からずれる。開いてから少しの間は、高さが変わるたびに
// 最新へ戻し直す。ユーザーが自分で触って動かしたら、その時点でやめる。
let landingCleanup = null;
let landingAfterSend = false;
function stopLanding() {
  landingAfterSend = false;
  if (landingCleanup) { landingCleanup(); landingCleanup = null; }
}
function holdLanding(seq, { sent = false, ms = 1500 } = {}) {
  stopLanding();
  if (typeof window === 'undefined') return;
  landingAfterSend = sent;
  const stillThis = () => seq === threadLoadSeq && view.value === 'thread';
  const repin = () => { if (stillThis()) { pinToLatest(); updateAtLatest(); } };
  const timers = [0, 80, 200, 400, 800, ms].map((t) => setTimeout(repin, t));
  let ro = null;
  // メッセージ欄は高さが固定で、中身が伸びても自分の大きさは変わらない。
  // 画像などで吹き出しの高さが後から変わるのを拾うため、欄と各行を見る。
  const target = document.querySelector('.thread-screen') || document.body;
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(repin);
    ro.observe(target);
    const msgs = messagesEl();
    if (msgs) { ro.observe(msgs); Array.from(msgs.children).forEach((c) => ro.observe(c)); }
  }
  // 取り直しで追加された吹き出しの画像も対象にする。
  const msgEl = messagesEl();
  if (sent && msgEl) msgEl.addEventListener('load', repin, true);
  const touch = () => stopLanding();
  window.addEventListener('touchstart', touch, { passive: true, once: true });
  window.addEventListener('wheel', touch, { passive: true, once: true });
  const end = setTimeout(stopLanding, ms + 100);
  landingCleanup = () => {
    timers.forEach(clearTimeout);
    clearTimeout(end);
    if (ro) ro.disconnect();
    if (sent && msgEl) msgEl.removeEventListener('load', repin, true);
    window.removeEventListener('touchstart', touch);
    window.removeEventListener('wheel', touch);
  };
}

watch(() => displayMessages.value.length, async (n, prev) => {
  if (view.value !== 'thread' || threadLoading.value || !(n > prev) || prev === 0) return;
  if (atLatest.value) await scrollToLatest();
});

// push=false は「URLは既にその会話を指している」呼び出し用
// (深リンク起動・ログイン直後・popstate)。存在しない会話だった場合は
// エラーを一覧側に出し、URLも一覧へ戻す (リトライはしない)。
async function openThread(id, { push = true, engine = null } = {}) {
  stopLanding();
  drawerOpen.value = false;
  const seq = ++threadLoadSeq;
  // 前回の内容があればそれを表示したまま背景で取り直す。読み込み表示は
  // その会話を初めて開くときだけ。
  let cached = threadCache.get(id);
  if (!cached) {
    // メモリに無ければ IndexedDB の保存分を試す。リロード直後でも
    // 前回の内容を読み込み表示なしで即表示する。
    try {
      cached = await loadLocalThread(id);
    } catch {
      cached = null;
    }
    // 待っている間に別画面・別会話へ移っていたら、その画面の処理に任せる。
    if (seq !== threadLoadSeq) return;
    if (cached && cached.messages.length) {
      cacheThread(id, cached); // メモリにも載せる (以降はこちらが先に効く)
    } else {
      cached = null;
    }
  }
  // 画面状態は次の await までにまとめて切り替える。currentId だけを
  // 先に書き換えると、エンジン変更を拾った選択状態の監視が途中状態
  // (view がまだ翻訳画面) のURLを書き込んでしまう (会話URLの
  // リロードで一瞬 /ai/translate/... へ遷移して見えた)。
  currentId.value = id;
  const entry = requests.value.find((r) => r.id === id);
  currentTitle.value = entry?.title || '';
  currentEngine.value = normalizeEngine(engine === 'group' ? 'group' : entry?.engine);
  messages.value = cached ? cached.messages : [];
  if (cached) {
    currentStatus.value = cached.status;
    if (cached.title) currentTitle.value = cached.title;
    if (cached.engine) currentEngine.value = cached.engine;
  }
  threadError.value = '';
  editingTitle.value = false;
  confirmDeleteId.value = null;
  view.value = 'thread';
  if (currentEngine.value === 'group') {
    // グループ会話の中身は GroupChat が group_read で取る。
    messages.value = [];
    currentStatus.value = '';
    threadLoading.value = false;
    syncUrl(push);
    return;
  }
  threadLoading.value = !cached;
  // 前回の内容 (キャッシュ) を出した直後に、取得を待たず最新へ着地する。
  // 取得後の位置合わせまで画面が中途半端な位置のまま見えるのを防ぐ。
  if (cached && cached.messages.length > 0) { await scrollToLatest(); holdLanding(seq); }
  // Slack の返信を取り込むのは Slack 経由の会話だけ (サーバー側)。
  const fast = !cached && isSlackEngine(currentEngine.value);
  let res;
  try {
    // 初めて開く会話は、まず保存済みの内容だけを速く取って表示する
    // (Slack の返信取り込みを待たない)。取り込みは表示後に裏で行う。
    res = await refreshThread({ fast });
  } finally {
    // 読み込み中表示を解除するのは、この読み込みが今も最新の
    // ときだけ (後から始まった別の読み込みの表示を消さない)。
    if (seq === threadLoadSeq) threadLoading.value = false;
  }
  // 取得の途中で別画面・別会話へ移っていたら、その画面の処理に
  // 任せる (URL の書き換えやスクロールは行わない)。
  if (seq !== threadLoadSeq) return;
  // 認証切れでセッションが消えた場合は handleAuthFailure 側の表示
  // (サインイン画面) に任せ、URLも触らない。
  if (!session.value) return;
  if (res && res.notFound) {
    stopPolling();
    currentId.value = null;
    currentStatus.value = '';
    currentTitle.value = '';
    messages.value = [];
    openNew();
    threadError.value = '指定された会話が見つかりませんでした。';
    syncUrl(false);
    loadList();
    return;
  }
  syncUrl(push);
  if (fast && res && res.ok) void refreshThreadInBackground();
  if (messages.value.length > 0) { await scrollToLatest(); holdLanding(seq); }
}

// 一覧への遷移 (削除後など内部都合のもの) は履歴に積む (push) が
// 原則で、呼び出し側の指定に従う。画面上の戻る導線はヘッダーの
// タブとブラウザの戻るが担う。
function backToList({ push = true } = {}) {
  stopPolling();
  invalidateThreadLoad();
  openNew();
  syncUrl(push);
  loadList();
}

// ヘッダーのロゴ (ブランド) を押したときの遷移先はトップ =
// 翻訳タブ (既定の画面)。どの画面からでもここへ戻れるため、
// 画面ごとの戻るリンクは置かない。
function goHome() {
  openTranslate();
  syncUrl(true);
}

// ブラウザの戻る/進む: URLに合わせて画面と選択状態を復元する。
// URL自体はブラウザが書き換え済みなので push はせず、最後に
// 現在の状態で URL を正規化する (replace)。
async function onPopState() {
  if (!session.value) return;
  const route = readRoute();
  const id = routeThreadId();
  if (id) {
    if (route.model) groqModel.value = route.model;
    if (view.value === 'thread' && currentId.value === id) return;
    await openThread(id, { push: false, engine: route.engine });
    return;
  }
  await applyScreenRoute(route);
  syncUrl(false);
}

// 戻り値で成否を返す (openThread が「会話が無い」を判別するため)。
// それ以外の呼び出し元 (送信後・ポーリング) は従来どおり無視する。
// replace=true は「手元の楽観表示をサーバー側の内容で揃え直す」用
// (直接 Groq 経路の登録後)。通常のマージでは、手元だけにある
// 楽観表示のタイムスタンプ違いが二重表示になるため用意した。
async function refreshThread({ replace = false, fast = false } = {}) {
  const candidate = session.value;
  if (!candidate || !currentId.value || currentEngine.value === 'group') return { ok: true, notFound: false };
  // 取得の対象と世代を控える。応答が返るまでの間に別画面・別会話
  // へ移っていたら、その応答は今の画面のものではないので、状態へ
  // 書き込まずに捨てる (前の会話の内容が遷移先に出るのを防ぐ)。
  const targetId = currentId.value;
  const seq = threadLoadSeq;
  const stale = () => session.value !== candidate || seq !== threadLoadSeq || currentId.value !== targetId;
  // 仮ID (local-…) はまだサーバーに無い会話。取りに行かず、手元の
  // 表示のままにする (送信が完了すれば completeOutboxJob が本物の
  // ID へ付け替え、そのあと通常どおり取り直す)。
  if (isTempId(targetId)) return { ok: true, notFound: false };
  threadFetchesInFlight += 1;
  try {
    const data = await result(candidate.token, targetId, fast ? { collect: false } : undefined);
    if (stale()) return { ok: false, notFound: false };
    currentStatus.value = data.status;
    if (typeof data.engine === 'string') currentEngine.value = normalizeEngine(data.engine);
    if (typeof data.title === 'string') currentTitle.value = data.title;
    const merged = replace
      ? mergeMessages(queuedSendsFor(targetId).map(outboxMessage), data.messages)
      : mergeMessages(messages.value, data.messages);
    // 内容が変わっていなければ配列を差し替えない。変化のない
    // ポーリングで表示全体 (Markdown 描画を含む) の再計算が
    // 走るのを防ぐ。
    if (!sameMessages(messages.value, merged)) messages.value = merged;
    // 開いている会話の返信は見た扱いにする (詳細側のポーリングで
    // 届いた返信も、一覧へ戻ったときに未読にならないように)。見た
    // 最新の返信の msg_id も記録し、同じラウンドに後から届いた返信を
    // 未読にできるようにする (msg_id を返さない旧バックエンドでは
    // 従来どおりラウンドだけの記録になる)。
    if (data.status === 'replied') {
      const lastIn = [...(Array.isArray(data.messages) ? data.messages : [])]
        .reverse()
        .find((m) => m && m.direction === 'in' && m.msg_id);
      seenMap.value = markSeen(
        seenMap.value || {}, currentId.value, data.round,
        lastIn ? String(lastIn.msg_id) : undefined,
      );
      saveSeen(seenMap.value);
    }
    // サーバーにも既読を伝える (RSS は未読の Instinct の返信だけ出す)。
    // サーバー側の既読は「その時刻までの返信」なので、同じ回に短い受付の
    // 返信のあと本回答が届く場合も、新しい返信が来るたびに伝え直す
    // (回ごとに1回だけだと、本回答が RSS の未読に残る)。失敗しても画面には
    // 影響させない。
    if (currentEngine.value === 'instinct') {
      const lastIn = [...messages.value].reverse().find((m) => m.direction === 'in');
      if (lastIn) {
        const key = targetId + ':' + lastIn.at + ':' + lastIn.text.length;
        if (!readReported.has(key)) {
          readReported.add(key);
          markRead(session.value.token, targetId).catch(() => { readReported.delete(key); });
        }
      }
    }
    cacheThread(targetId, {
      messages: messages.value, status: data.status, title: currentTitle.value, engine: currentEngine.value,
    });
    syncThreadPolling(data.status);
    return { ok: true, notFound: false };
  } catch (e) {
    if (handleAuthFailure(e, candidate)) return { ok: false, notFound: false };
    // 対象が切り替わった後の失敗は、今の画面のエラー欄に出さない。
    if (stale()) return { ok: false, notFound: false };
    // 既に表示中の内容がある背景更新の失敗は、前回の内容を残して
    // 静かに次回へ回す (エラー表示で画面を揺らさない)。
    const notFound = !!(e && e.message === 'request not found');
    if (notFound) {
      threadCache.delete(targetId);
      deleteLocalThread(targetId).catch(() => {});
    }
    if (notFound || messages.value.length === 0) threadError.value = '会話を取得できませんでした。';
    return { ok: false, notFound };
  } finally {
    threadFetchesInFlight -= 1;
  }
}

// ポーリング用。前の取得が終わっていなければ今回は見送る。
function pollThread() {
  if (threadFetchesInFlight > 0) return undefined;
  return refreshThread();
}

// 状態に応じてポーリング間隔を切り替える。pending は5秒、
// timeout は60秒、それ以外 (replied 等) は止める。ただし
// instinct は受付の短い返信の後に本回答が来るため、replied
// でも開いている間は15秒間隔で取り直す。同じ間隔で
// 動いていれば張り直さない。画面を離れるときの stopPolling は
// どちらの間隔のタイマーも止める。
function syncThreadPolling(status) {
  const ms = status === 'pending' ? PENDING_POLL_MS
    : status === 'timeout' ? TIMEOUT_POLL_MS
    : status === 'replied' && isSlackEngine(currentEngine.value) ? 15_000
      : 0;
  if (ms === 0) {
    stopPolling({ preserveSendLanding: true });
    return;
  }
  if (pollTimer && pollIntervalMs === ms) return;
  stopPolling({ preserveSendLanding: true });
  pollIntervalMs = ms;
  pollTimer = setInterval(pollThread, ms);
}

function stopPolling({ preserveSendLanding = false } = {}) {
  if (!preserveSendLanding || !landingAfterSend) stopLanding();
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  pollIntervalMs = 0;
}

// ---- 翻訳パネル ----

function openTranslate() {
  stopPolling();
  invalidateThreadLoad();
  view.value = 'translate';
  // タブで入ったときも、モデルが自動の既定のままなら言語に
  // 追随させる。
  if (!modelExplicit.value) autoTranslateModel();
  loadTranslateHistory();
  scrollScreenToTop();
}

// 原文⇄訳先の入れ替え。原文側が自動判定のときは、検出できた言語
// (無ければ前回値) を原文言語として固定してから入れ替える。
// 訳文があればそれを新しい原文にし、出力は空に戻す。
function swapTranslateLangs() {
  const from = effectiveTranslateSource.value;
  const to = translateTarget.value;
  translateSource.value = to;
  translateTarget.value = from;
  lastTranslateSource.value = from;
  if (translateOutput.value) {
    translateInput.value = translateOutput.value;
    translateOutput.value = '';
    translateStatus.value = '';
    translateId = null;
    stopTranslatePolling();
  }
}

function stopTranslatePolling() {
  if (translateTimer) {
    clearTimeout(translateTimer);
    translateTimer = null;
  }
}

// 一覧の1件とその result から、翻訳履歴の行データを組み立てる。
// 原文・言語の組は送信文 (翻訳依頼の指示文つき) から読み取り、
// 訳文は最後の返信から取る。result が取れなかった場合は送信文
// (一覧の preview) だけで組み立て、訳文は空に倒す。翻訳依頼として
// 読み取れないものは null (履歴には載せない)。
function buildHistoryEntry(item, data) {
  const msgs = data && Array.isArray(data.messages) ? data.messages : [];
  const out = msgs.find((m) => m.direction === 'out');
  const ins = msgs.filter((m) => m.direction === 'in');
  const parsed = parseTranslateRequest(out ? out.text : '') || parseTranslateRequest(item.preview);
  if (!parsed) return null;
  return {
    id: item.id,
    created_at: item.created_at,
    status: item.status,
    source: parsed.source,
    target: parsed.target,
    original: parsed.original,
    translated: ins.length ? ins[ins.length - 1].text : '',
  };
}

// 翻訳履歴を取り直す (背景更新と同じ流儀: 多重実行は同じ
// Promise を返し、失敗してもパネル本体は邪魔しない)。
// ai-gas が種別 (kind) に対応する前は list が全件を返すため、
// 翻訳依頼として読み取れるものだけを行にする (通常の会話は
// 履歴に混ざらない)。対応後は kind=translate の分だけが返る。
async function loadTranslateHistory() {
  const candidate = session.value;
  if (!candidate) return;
  if (translateHistoryInFlight) return translateHistoryInFlight;
  translateHistoryLoading.value = true;
  const run = (async () => {
    try {
      const data = await listRequests(candidate.token, { kind: 'translate', timeoutMs: TRANSLATE_API_TIMEOUT_MS });
      if (session.value !== candidate) return;
      const server = normalizeRequests(data.requests);
      let visible = server;
      if (deletedHistoryIds.value.size > 0) {
        // 墓標がある間は、サーバーがまだ返している (=削除前の古い
        // 応答の可能性がある) IDだけを除外して表示する (一覧側の
        // applyList と同じ流儀)。
        const serverIds = new Set(server.map((r) => r.id));
        deletedHistoryIds.value = new Set([...deletedHistoryIds.value].filter((id) => serverIds.has(id)));
        visible = server.filter((r) => !deletedHistoryIds.value.has(r.id));
      }
      // 全削除で画面から落とす対象は、表示行 (最大20件) ではなく
      // 読み込み済みの翻訳の全件。一時的に空・部分的な一覧が返っても、
      // 既知の対象を落とさない
      // (削除済みは墓標で除く。再読み込みでサーバーと再同期する)。
      translateAllIds.value = [...new Set([
        ...translateAllIds.value,
        ...visible.filter((r) => isTranslateRequest(r.preview)).map((r) => r.id),
      ])].filter((id) => !deletedHistoryIds.value.has(id));
      const items = visible
        .filter((r) => isTranslateRequest(r.preview))
        .slice(0, TRANSLATE_HISTORY_LIMIT);
      const entries = await Promise.all(items.map(async (item) => {
        let detail = null;
        try {
          // 返信済みの行は保存済み内容だけで足りるので Slack 収集を
          // 省く速い読み出しにする。未返信の行だけ収集つきで読み、
          // 届いたばかりの訳文を履歴にも反映する。
          detail = await result(candidate.token, item.id, {
            collect: item.status === 'replied' ? false : undefined,
            timeoutMs: TRANSLATE_API_TIMEOUT_MS,
          });
        } catch (e) {
          if (handleAuthFailure(e, candidate)) return null;
        }
        return buildHistoryEntry(item, detail);
      }));
      if (session.value !== candidate) return;
      // 空・部分的な応答で既存の履歴を消さない。新しい行を優先して
      // 既知の行と統合し、削除済み (墓標) だけを除く。
      const byId = new Map(
        translateHistory.value
          .filter((h) => !deletedHistoryIds.value.has(h.id))
          .map((h) => [h.id, h]),
      );
      for (const entry of entries.filter(Boolean)) byId.set(entry.id, entry);
      translateHistory.value = [...byId.values()]
        .sort((a, b) => (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0))
        .slice(0, TRANSLATE_HISTORY_LIMIT);
      translateHistoryLoadedOnce.value = true;
    } catch (e) {
      handleAuthFailure(e, candidate);
    } finally {
      translateHistoryLoading.value = false;
      translateHistoryInFlight = null;
    }
  })();
  translateHistoryInFlight = run;
  return run;
}

// 履歴の行を選んだとき: その原文と訳文をペインに読み込み、
// 言語の組も合わせる (再編集・再翻訳できる状態にする)。
// 会話画面へは遷移しない。
function applyHistoryEntry(entry) {
  stopTranslatePolling();
  translateId = null;
  translateSource.value = entry.source || TRANSLATE_SOURCE_AUTO;
  if (entry.target) translateTarget.value = entry.target;
  translateInput.value = entry.original;
  translateOutput.value = entry.translated || '';
  translateStatus.value = entry.translated ? 'replied' : '';
}

// ask / result の応答を受け取れなくても、裏側では翻訳が完了して
// 履歴に残っていることがある (応答待ちの打ち切りなど)。履歴を
// 取り直し、今回の原文・訳先に合う新しい訳文があればそれを表示
// する。再送信はしないので、同じ依頼が重複することもない。
async function recoverTranslateFromHistory() {
  await loadTranslateHistory();
  const hit = translateHistory.value.find((h) => h.original === translateRunText
    && h.target === translateRunTarget
    && h.translated
    && (Date.parse(h.created_at || '') || 0) >= translateRunStartedAt - 60_000);
  if (!hit) return false;
  translateId = hit.id;
  translateOutput.value = hit.translated;
  translateStatus.value = 'replied';
  return true;
}

// 翻訳の裏会話を1回取りに行き、決着していたら訳文を出す。
// 戻り値は「まだ待つかどうか」。instinct は受付の短い返信の
// 後に本回答が来るため、replied でも最新の返信を表示しながら
// 15秒間隔で取り直し続ける (会話画面と同じ扱い)。履歴の
// 取り直しは訳文が変わったときだけにする。
async function fetchTranslateOnce() {
  if (!session.value || !translateId) return false;
  try {
    const data = await result(session.value.token, translateId, { timeoutMs: TRANSLATE_API_TIMEOUT_MS });
    translateResultErrors = 0;
    if (data.status === 'replied') {
      const replies = (data.messages || []).filter((m) => m.direction === 'in');
      const latest = replies.length ? replies[replies.length - 1].text : '';
      const changed = latest !== translateOutput.value;
      translateOutput.value = latest;
      translateStatus.value = 'replied';
      if (changed) loadTranslateHistory();
      if (isSlackEngine(translateRunEngine)) {
        translatePollMs = 15_000;
        return true;
      }
      return false;
    }
    if (data.status === 'timeout') {
      translateStatus.value = 'timeout';
      return false;
    }
    translatePollMs = 5000;
    return true;
  } catch (e) {
    if (handleAuthFailure(e)) return false;
    // 一時的な取得失敗では諦めず、ポーリングを続ける。裏側では
    // 翻訳が進んでいることが多いため、次回以降で拾える。
    translateResultErrors += 1;
    if (translateResultErrors <= TRANSLATE_RESULT_ERROR_LIMIT) {
      if (!translateOutput.value) translateStatus.value = 'pending';
      translatePollMs = 5000;
      return true;
    }
    if (await recoverTranslateFromHistory()) {
      if (isSlackEngine(translateRunEngine)) {
        translatePollMs = 15_000;
        return true;
      }
      return false;
    }
    translateStatus.value = 'error';
    return false;
  }
}

// 次のポーリングを予約する。間隔は fetchTranslateOnce が
// 状態に応じて translatePollMs に入れる。
function scheduleTranslatePoll() {
  translateTimer = setTimeout(async () => {
    if (await fetchTranslateOnce()) scheduleTranslatePoll();
  }, translatePollMs);
}

// 翻訳の Groq 直接経路: ブラウザから Groq を直接呼び、訳文を
// 即時に表示する。履歴への登録 (register) は裏で行い、成否は
// 表示をブロックしない (失敗しても訳文は表示したまま)。
// 鍵が取れない・直接呼び出しが失敗したら false を返し、
// 呼び出し側が従来の ask フローへフォールバックする。
async function tryDirectTranslate(prompt) {
  const client = groqDirectClient();
  if (!client) return false;
  let answerText;
  try {
    answerText = await client.chat({
      model: groqModel.value,
      messages: [{ role: 'user', content: prompt }],
    });
  } catch {
    return false;
  }
  if (typeof answerText !== 'string' || !answerText) return false;
  translateOutput.value = answerText;
  translateStatus.value = 'replied';
  saveGroqModelPref(groqModel.value);
  try {
    const reg = client.register({ model: groqModel.value, prompt, answer: answerText, kind: 'translate' });
    if (reg && typeof reg.then === 'function') {
      // 登録できたら履歴を取り直して、その場で履歴にも出す。
      reg.then(() => loadTranslateHistory(), () => {});
    }
  } catch {
    // 登録の失敗は表示に影響させない。
  }
  return true;
}

async function runTranslate() {
  const text = translateInput.value.trim();
  if (!text || translateStatus.value === 'pending') return;
  nowMs.value = Date.now();
  if (!canSend.value) return;
  stopTranslatePolling();
  translateRunEngine = translateEngine.value;
  translateResultErrors = 0;
  translateRunText = text;
  translateRunTarget = translateTarget.value;
  translateRunStartedAt = Date.now();
  translateOutput.value = '';
  translateStatus.value = 'pending';
  const prompt = buildTranslateRequest(text, {
    source: translateSource.value,
    target: translateTarget.value,
  });
  // Groq のときは、まずブラウザから直接呼ぶ経路を試す。
  if (translateEngine.value === 'groq' && await tryDirectTranslate(prompt)) return;
  let data;
  try {
    // 翻訳の裏会話には種別 (kind=translate) を付ける。一覧画面には
    // サーバー側で翻訳が除かれて返り、翻訳履歴は種別で取り直す。
    const askOpts = { kind: 'translate', timeoutMs: TRANSLATE_API_TIMEOUT_MS };
    if (translateEngine.value === 'groq') askOpts.model = groqModel.value;
    data = await ask(session.value.token, prompt, translateEngine.value, askOpts);
    if (translateEngine.value === 'groq') saveGroqModelPref(groqModel.value);
    translateId = data.id;
  } catch (e) {
    if (handleAuthFailure(e)) return;
    // ask の応答を受け取れなくても、裏側で受け付けられて翻訳が
    // 完了していることがある。再送信せず履歴から拾う。
    if (await recoverTranslateFromHistory()) {
      if (isSlackEngine(translateRunEngine)) { translatePollMs = 15_000; scheduleTranslatePoll(); }
      return;
    }
    translateStatus.value = 'error';
    return;
  }
  // 新しいバックエンドは Groq の回答文を ask の応答自体に含める。
  // その場合は result を取りに行かず、即時に訳文として表示する。
  if (typeof data.answer === 'string' && data.answer) {
    translateOutput.value = data.answer;
    translateStatus.value = 'replied';
    loadTranslateHistory();
    return;
  }
  // Groq は即時に返ることもあるので、まず1回取りに行く。
  if (await fetchTranslateOnce()) scheduleTranslatePoll();
}

// 次の往復番号 (手元にある最大の round + 1)。
function nextRound() {
  return messages.value.reduce((mx, m) => Math.max(mx, Number(m.round) || 0), 0) + 1;
}

// 送信文と回答文を、その場の表示用に手元へ足す (楽観表示)。
// サーバー側の内容との揃え直しは refreshThread({replace:true})
// が担う。
// 送った内容を会話のキャッシュにも即反映する。送信の応答を待つ間に
// 別の会話へ移っても、戻ったときに送った文が先に表示される
// (その後に背景で取り直して揃える)。表示中の会話でなければ
// messages (画面) は触らない。
function addLocalMessages(id, msgs) {
  if (id === currentId.value) messages.value = mergeMessages(messages.value, msgs);
  if (!id) return;
  const cached = threadCache.get(id);
  cacheThread(id, { ...(cached || { messages: [], status: '', title: '', engine: '' }), messages: mergeMessages(cached ? cached.messages : [], msgs) });
}

function appendLocalExchange(text, answerText, round, id = currentId.value) {
  const at = new Date().toISOString();
  addLocalMessages(id, [
    { round, direction: 'out', text, at },
    { round, direction: 'in', text: answerText, at },
  ]);
}

// Groq から回答を取得しても、ai-gas の履歴への登録が確認できて
// 初めて会話に表示する。直接呼び出し自体が失敗した場合だけ ask / answer へ。
async function tryDirectChat(text, candidate, seq) {
  const client = groqDirectClient();
  if (!client) return false;
  const id = currentId.value;
  const model = groqModel.value;
  const round = nextRound();
  let answerText;
  try {
    answerText = await client.chat({
      model,
      messages: id ? groqContextMessages(text) : [{ role: 'user', content: text }],
    });
  } catch (e) {
    if (e?.message === 'unauthorized' || session.value !== candidate || seq !== threadLoadSeq) throw e;
    return false;
  }
  if (typeof answerText !== 'string' || !answerText) return false;
  nowMs.value = Date.now();
  if (!canSend.value || session.value !== candidate || seq !== threadLoadSeq) throw new Error('session_changed');
  const entry = { model, prompt: text, answer: answerText, ...(id ? { id } : {}) };
  const data = await client.register(entry);
  if (data?.ok !== true || typeof data.id !== 'string' || !data.id) throw new Error('api_error');
  if (session.value !== candidate || seq !== threadLoadSeq) return true;
  dropOptimisticOut();
  if (!id) {
    currentId.value = data.id;
    currentEngine.value = 'groq';
    saveEnginePref(newEngine.value);
    syncUrl(true);
  }
  appendLocalExchange(text, answerText, data.round || round, data.id);
  currentStatus.value = 'replied';
  saveGroqModelPref(model);
  noteSentInList(data.id, 'groq', text, data.round || round, 'replied');
  void refreshThread({ replace: true });
  return true;
}

// 送信した瞬間に、送信文を会話へ仮表示する (サーバーの応答を待たない)。
// 応答が来たら仮表示を外して確定した内容に置き換え、失敗したら外す。
function isOptimisticOut(m) {
  return `${m.round}|${m.direction}|${m.at}` === optimisticKey.value;
}
function showOptimisticOut(text, attachments) {
  const msg = { round: nextRound(), direction: 'out', text, at: new Date().toISOString() };
  if (attachments && attachments.length) msg.attachments = attachments;
  optimisticKey.value = `${msg.round}|out|${msg.at}`;
  messages.value = mergeMessages(messages.value, [msg]);
}
function dropOptimisticOut() {
  const key = optimisticKey.value;
  if (!key) return;
  optimisticKey.value = '';
  messages.value = messages.value.filter((m) => `${m.round}|${m.direction}|${m.at}` !== key);
}

// 送信が通ったら、会話一覧 (ドロワー含む) にその会話を反映する。
// 新しい会話は先頭へ足し、既存の会話は往復数・状態・最終更新を更新する。
// そのうえで背景で一覧を取り直し、サーバー側の内容へ揃える。
function noteSentInList(id, engine, text, round, status) {
  if (!id) return;
  const now = new Date().toISOString();
  const rest = requests.value.filter((r) => r.id !== id);
  const prev = requests.value.find((r) => r.id === id);
  const entry = prev
    ? { ...prev, status, round, last_activity_at: now }
    : {
      id, engine: normalizeEngine(engine), status, round, created_at: now, last_activity_at: now,
      title: '', preview: String(text).split('\n')[0].trim().slice(0, 50),
    };
  requests.value = [entry, ...rest];
  void refreshListInBackground();
}

// 新しい依頼で「グループ」を選んだとき: 最初の発言の1行目を
// グループ名にして作成し、そのまま最初の発言として送る。
// 作成の応答が失われても同じ作成IDで確認できるよう、試行を
// sessionStorage に残す (旧グループ画面と同じ流儀)。
const GROUP_CREATE_KEY = 'ai:group-create-check:v1';
function freshGroupId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
function loadGroupCreateAttempt() {
  try {
    const a = JSON.parse(sessionStorage.getItem(GROUP_CREATE_KEY) || 'null');
    return a && /^[a-f0-9]{32}$/.test(a.id) && typeof a.title === 'string' ? a : null;
  } catch { return null; }
}
function keepGroupCreateAttempt(attempt) {
  try {
    if (attempt) sessionStorage.setItem(GROUP_CREATE_KEY, JSON.stringify(attempt));
    else sessionStorage.removeItem(GROUP_CREATE_KEY);
  } catch { /* optional reconciliation on reload */ }
}

async function sendNewGroup(text, outAtts, candidate) {
  const title = text.split('\n')[0].trim().slice(0, 100) || 'グループ';
  const prev = loadGroupCreateAttempt();
  const attempt = prev && prev.title === title ? prev : { id: freshGroupId(), title };
  keepGroupCreateAttempt(attempt);
  const { group } = await createGroup(candidate.token, attempt.title, attempt.id);
  if (!group?.id) throw new Error('invalid_group');
  keepGroupCreateAttempt(null);
  await sendGroup(candidate.token, group.id, {
    clientMessageId: freshGroupId(),
    text,
    attachments: outAtts.map((a) => ({ fileId: a.fileId })),
  });
  return group;
}

async function send() {
  const text = draft.value.trim();
  if (!text || sending.value || attachmentsUploading.value) return;
  nowMs.value = Date.now();
  if (!canSendChat.value) return;
  if (text.length > draftLimit.value) {
    threadError.value = `${draftLimit.value.toLocaleString('ja-JP')}字を超えています。分けて送ってください。`;
    return;
  }
  const candidate = session.value;
  const sendKey = currentDraftKey();
  const sendSeq = threadLoadSeq;
  if (!outboxLoaded) {
    await ensureOutboxLoaded();
    nowMs.value = Date.now();
    if (!canSendChat.value || sending.value || session.value !== candidate || sendSeq !== threadLoadSeq
      || currentDraftKey() !== sendKey || draft.value.trim() !== text) return;
  }
  const outAtts = canAttach.value
    ? attachments.value
      .filter((a) => a.fileId && !a.error)
      .map((a) => ({ name: a.name, url: a.url, fileId: a.fileId, contentType: a.contentType }))
    : [];
  if (!currentId.value && newEngine.value === 'group') {
    sending.value = true;
    threadError.value = '';
    try {
      const group = await sendNewGroup(text, outAtts, candidate);
      if (session.value !== candidate) return;
      clearDraftFor(sendKey);
      const now = new Date().toISOString();
      requests.value = [{
        id: group.id, engine: 'group', status: 'group', round: 1,
        created_at: now, last_activity_at: now, title: group.title, preview: '',
      }, ...requests.value.filter((r) => r.id !== group.id)];
      currentId.value = group.id;
      currentEngine.value = 'group';
      currentTitle.value = group.title;
      currentStatus.value = '';
      messages.value = [];
      view.value = 'thread';
      syncUrl(true);
      void refreshListInBackground();
    } catch (e) {
      if (!handleAuthFailure(e, candidate) && session.value === candidate) {
        threadError.value = 'グループを作成できませんでした。入力した文は残ります。もう一度お試しください。';
      }
    } finally {
      sending.value = false;
    }
    return;
  }
  sending.value = true;
  threadError.value = '';
  if (failedSends.value[sendKey]) delete failedSends.value[sendKey];
  // 送信を始めた時点で、入力欄と添付プレビューをその場で空にする
  // (サーバーの応答を待たない)。送った文はすぐ会話へ出る。
  draft.value = '';
  attachments.value = [];
  draftStore.delete(sendKey);
  attachmentStore.delete(sendKey);
  try {
    // 仮IDの会話は、ask がまだキューにあるあいだは「既存会話への続き」
    // (仮ID宛ての answer) として積む。ask が失敗で落ちた後の仮IDの
    // 会話はサーバーに無いので、続きではなく新規の ask として送る。
    const isTemp = isTempId(currentId.value);
    const pendingAsk = isTemp
      && outboxEntries.value.some((j) => j.kind === 'ask' && j.tempId === currentId.value);
    const isNew = !currentId.value || (isTemp && !pendingAsk);
    const engine = currentId.value ? currentEngine.value : newEngine.value;
    const round = isNew ? 1 : nextRound();
    // Groq の会話は、まずブラウザから直接呼ぶ経路を試す (表示も即時)。
    // 仮IDの会話 (直前の送信がまだサーバーへ届いていない) は直接経路を
    // 使えないので、キュー行きにする。
    if (engine === 'groq' && !isTemp) {
      showOptimisticOut(text, outAtts);
      // 送信直後に「最新へ」と同じ位置へ移す (サーバーの応答は待たない)。
      void followSentMessage();
      if (await tryDirectChat(text, candidate, sendSeq)) {
        clearDraftFor(sendKey);
        return;
      }
      dropOptimisticOut();
    }
    // local-first: 送信は未送信キューへ積み、画面は即座に進める。
    // サーバーへの送信・失敗時の再送は裏の flushOutbox が担う。
    const job = {
      key: `send-${Date.now().toString(36)}-${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0')}`,
      // 仮IDの会話への続きは answer として積む (仮IDのまま)。仮ID宛ての
      // answer は送れないので dueOutboxEntries では外れ、ask が本物の
      // IDへ付け替わった時点で completeOutboxJob が id を書き換える。
      kind: isNew ? 'ask' : 'answer',
      engine,
      text,
      round,
      attachments: outAtts,
      createdAt: Date.now(),
    };
    if (engine === 'groq') job.model = groqModel.value;
    if (isNew) {
      job.tempId = currentId.value || newTempId();
      // 新しい会話は仮IDで即座に会話画面へ進む (応答待ちなし)。
      // サーバーのIDが返ったら completeOutboxJob が URL と
      // キャッシュ・一覧を本物のIDへ付け替える。
      currentId.value = job.tempId;
      currentStatus.value = 'pending';
      currentEngine.value = normalizeEngine(engine);
      saveEnginePref(newEngine.value);
      if (newEngine.value === 'groq') saveGroqModelPref(groqModel.value);
      noteSentInList(job.tempId, engine, text, round, 'pending');
      syncUrl(true);
    } else {
      job.id = currentId.value;
      noteSentInList(job.id, engine, text, round, 'pending');
    }
    clearDraftFor(sendKey);
    addLocalMessages(outboxThreadId(job), [outboxMessage(job)]);
    // 送信直後に「最新へ」と同じ位置へ移す (送った文が見える状態にする)。
    // サーバーの受付は待たない。失敗時は文が入力欄へ戻る。
    void followSentMessage();
    outboxEntries.value = enqueueOutbox(outboxEntries.value, job);
    persistOutbox();
    void flushOutbox();
  } catch (e) {
    // Groq の回答が得られても、登録の応答が無ければ送信成功にしない。
    // 受理されたか不明な登録を別経路で再送すると重複するため、自動では送らない。
    if (sendSeq === threadLoadSeq) dropOptimisticOut();
    draftStore.set(sendKey, text);
    if (currentDraftKey() === sendKey) draft.value = text;
    if (!handleAuthFailure(e, candidate) && session.value === candidate && sendSeq === threadLoadSeq) {
      threadError.value = 'サーバーへの保存を確認できませんでした。再送する前に会話を更新して確認してください。';
    }
  } finally {
    sending.value = false;
  }
}

function startEditTitle() {
  if (!currentId.value) return;
  titleDraft.value = currentTitle.value || '';
  editingTitle.value = true;
}

// 一覧の ⋯ メニューから名前を変更する。その会話を開いて、名前の
// 入力欄を出し、入力欄が見える位置へ移す。
async function renameFromList(r, event) {
  const menu = event && event.target && typeof event.target.closest === 'function'
    ? event.target.closest('details') : null;
  if (menu) menu.open = false;
  if (!(view.value === 'thread' && currentId.value === r.id)) {
    await openThread(r.id);
  } else {
    closeDrawer();
  }
  if (currentId.value !== r.id) return;
  startEditTitle();
  await nextTick();
  const input = document.querySelector('.thread-actions .title-input');
  if (input) {
    if (typeof input.scrollIntoView === 'function') input.scrollIntoView({ block: 'center' });
    input.focus();
  }
}

function cancelEditTitle() {
  editingTitle.value = false;
}

async function saveTitle() {
  if (!currentId.value || savingTitle.value || !session.value) return;
  savingTitle.value = true;
  threadError.value = '';
  try {
    const data = await rename(session.value.token, currentId.value, titleDraft.value.trim());
    currentTitle.value = data.title || '';
    const entry = requests.value.find((r) => r.id === currentId.value);
    if (entry) entry.title = currentTitle.value;
    editingTitle.value = false;
  } catch (e) {
    if (!handleAuthFailure(e)) threadError.value = '名前を保存できませんでした。';
  } finally {
    savingTitle.value = false;
  }
}

function askDeleteFromList(r) {
  confirmDeleteAllKind.value = '';
  confirmDeleteId.value = r.id;
}

function askDeleteFromHistory(h) {
  confirmDeleteAllKind.value = '';
  confirmDeleteId.value = h.id;
}

function cancelDelete() {
  confirmDeleteId.value = null;
}

function askDeleteAll(kind) {
  confirmDeleteId.value = null;
  confirmDeleteAllKind.value = kind;
}

function cancelDeleteAll() {
  confirmDeleteAllKind.value = '';
}

// 削除の確定直後は行を消さず「削除中」(グレーアウト・操作無効) に
// する。開いている会話の削除なら一覧へ戻し、そこで行の状態を見せる。
// 行自体が消えるのは、サーバーが削除を受け付けた (finishDelete) とき。
function markDeletingLocally(id) {
  confirmDeleteId.value = null;
  if (view.value === 'thread' && id === currentId.value) {
    stopPolling();
    currentId.value = null;
    currentTitle.value = '';
    messages.value = [];
    backToList();
  }
}

// 削除が確定した会話を、その場で画面と記録から落とす。再取得を
// 待たないので、成功した瞬間に一覧から消える (reader と同じ)。
function applyDeletedLocally(id) {
  deletedIds.value = new Set([...deletedIds.value, id]);
  deletedHistoryIds.value = new Set([...deletedHistoryIds.value, id]);
  requests.value = requests.value.filter((r) => r.id !== id);
  threadCache.delete(id);
  deleteLocalThread(id).catch(() => {});
  // 端末に保存した一覧からも落とす (次回起動で復活しないように)。
  saveLocalList(requests.value).catch(() => {});
  translateHistory.value = translateHistory.value.filter((h) => h.id !== id);
  translateAllIds.value = translateAllIds.value.filter((x) => x !== id);
  if (seenMap.value && seenMap.value[id]) {
    const next = { ...seenMap.value };
    delete next[id];
    seenMap.value = next;
    saveSeen(seenMap.value);
  }
  confirmDeleteId.value = null;
  if (view.value === 'thread' && id === currentId.value) {
    stopPolling();
    currentId.value = null;
    currentTitle.value = '';
    messages.value = [];
    backToList();
  }
}

// 削除のエラーを、表示中の画面のエラー欄に出す (一覧・詳細・翻訳)。
function showDeleteError(message) {
  if (view.value === 'thread') threadError.value = message;
  else if (view.value === 'translate') translateHistoryError.value = message;
  else listError.value = message;
}

// 削除は確定直後に行をグレーアウト (「削除中」・操作無効) にし、
// サーバーへの削除依頼は裏で送る。ai-gas の delete は行の削除・
// Drive のゴミ箱・トリガー同期で数秒かかるため、受付を待ってから
// 行を消す (消えるまで待つと画面が固まって見える)。未完了のIDは
// 端末に残し (pendingDeletes)、閉じても再開できる。失敗しても自動で
// 再送し、上限を超えたらグレーアウトを解除してエラーを出す。
const pendingDeletes = ref([]);
// 削除をサーバーが受け付けるまでの間、行をグレーアウト (「削除中」)
// にして操作を無効化する対象のID。pendingDeletes がそのまま正。
const deletingIdSet = computed(() => new Set(pendingDeletes.value));
// 開いている会話が削除中か (深リンクなどで削除中の会話を開いた
// ときに、その旨を詳細画面へ出す)。
const currentDeleting = computed(() => !!currentId.value && deletingIdSet.value.has(currentId.value));
const deleteAttempts = new Map();
let deletesLoaded = false;
let deleteFlushing = false;
let deleteRetryTimer = null;

function persistPendingDeletes() {
  savePendingDeletes(pendingDeletes.value).catch(() => {});
}

async function resumeDeletes() {
  if (!session.value) return;
  if (!deletesLoaded) {
    deletesLoaded = true;
    try {
      const saved = await loadPendingDeletes();
      for (const id of saved) pendingDeletes.value = addPendingDelete(pendingDeletes.value, id);
    } catch { /* 読めなければ空のまま */ }
    // 未完了の削除はグレーアウト (削除中) で表示したまま再送する。
    // サーバーにまだある間は行が見えるのが正しい動作。
  }
  void flushDeletes();
}

function enqueueDelete(id) {
  pendingDeletes.value = addPendingDelete(pendingDeletes.value, id);
  persistPendingDeletes();
}

function finishDelete(id) {
  pendingDeletes.value = removePendingDelete(pendingDeletes.value, id);
  deleteAttempts.delete(id);
  persistPendingDeletes();
}

async function flushDeletes() {
  if (deleteFlushing || !session.value) return;
  deleteFlushing = true;
  if (deleteRetryTimer) { clearTimeout(deleteRetryTimer); deleteRetryTimer = null; }
  let retry = false;
  try {
    for (const id of [...pendingDeletes.value]) {
      if (!session.value) return;
      try {
        await deleteRequest(session.value.token, id);
        // サーバーが受け付けた時点で、グレーアウトしていた行を消す。
        finishDelete(id);
        applyDeletedLocally(id);
      } catch (e) {
        if (handleAuthFailure(e)) return;
        if (e && e.message === 'request not found') {
          // 既にサーバーに無い = 削除済みと同じ。行を消して終わり。
          finishDelete(id);
          applyDeletedLocally(id);
          continue;
        }
        const n = (deleteAttempts.get(id) || 0) + 1;
        deleteAttempts.set(id, n);
        if (n >= DELETE_MAX_ATTEMPTS) {
          // 削除できなかった。グレーアウトを解除して (個別削除の行は
          // 残っている) 知らせる。墓標に載っている分は外して一覧に
          // 戻す。
          finishDelete(id);
          deletedIds.value = new Set([...deletedIds.value].filter((x) => x !== id));
          deletedHistoryIds.value = new Set([...deletedHistoryIds.value].filter((x) => x !== id));
          showDeleteError('削除できなかった会話があります。一覧に戻しました。もう一度お試しください。');
          void loadList({ background: true });
          void loadTranslateHistory();
        } else {
          retry = true;
        }
      }
    }
  } finally {
    deleteFlushing = false;
    if (retry && session.value) {
      const worst = Math.max(...[...deleteAttempts.values()], 1);
      deleteRetryTimer = setTimeout(() => { deleteRetryTimer = null; void flushDeletes(); }, 1000 * 2 ** Math.min(worst, DELETE_MAX_ATTEMPTS));
    }
  }
}

async function doDelete(id) {
  if (!session.value || !id) return;
  threadError.value = '';
  listError.value = '';
  translateHistoryError.value = '';
  if (isTempId(id)) {
    // まだサーバーに無い仮会話: 未送信キューごと手元から落とすだけ。
    outboxEntries.value = outboxEntries.value.filter((j) => j && (j.tempId || j.id) !== id);
    persistOutbox();
    applyDeletedLocally(id);
    return;
  }
  enqueueDelete(id);
  markDeletingLocally(id);
  void flushDeletes();
}

// 全削除: 対象の種別 (一覧の通常会話=chat / 翻訳履歴の翻訳=
// translate) の会話をすべて削除する。個別削除と同じく、確定直後は
// 対象行をまとめて「削除中」(グレーアウト・操作無効) にし、行が
// 消えるのはサーバーが削除を受け付けてから。サーバー側の一括削除
// (delete_all) を1回呼ぶ: 一覧の応答は種別ごと最新20件までなので、
// 1件ずつの削除では21件目以降がサーバーに残り、次回読み込みで
// 復活してしまう。delete_all 未対応の旧バックエンドなどで失敗した
// ときだけ、グレーアウトのまま1件ずつの削除に切り替える (削除が
// 受け付けられた行から消える)。
async function doDeleteAll(kind) {
  if (!session.value) return;
  const ids = kind === 'translate'
    ? [...translateAllIds.value]
    : requests.value.map((r) => r.id);
  confirmDeleteAllKind.value = '';
  if (ids.length === 0) return;
  listError.value = '';
  translateHistoryError.value = '';
  const serverIds = [];
  for (const id of ids) {
    if (isTempId(id)) {
      // まだサーバーに無い仮会話: 未送信キューごと手元から落とすだけ
      // (サーバーの削除を待たないのでグレーアウトの対象外)。
      outboxEntries.value = outboxEntries.value.filter((j) => j && (j.tempId || j.id) !== id);
      persistOutbox();
      applyDeletedLocally(id);
    } else {
      serverIds.push(id);
    }
  }
  // 対象行をまとめてグレーアウト (「削除中」・操作無効) にする。
  // 開いている会話が対象なら一覧へ戻し、そこで行の状態を見せる。
  for (const id of serverIds) enqueueDelete(id);
  if (currentId.value && serverIds.includes(currentId.value)) {
    markDeletingLocally(currentId.value);
  }
  try {
    await deleteAllRequests(session.value.token, kind);
    // サーバーが一括削除を受け付けた: グレーアウトしていた行を消す。
    for (const id of serverIds) {
      finishDelete(id);
      applyDeletedLocally(id);
    }
  } catch (e) {
    if (handleAuthFailure(e)) return;
    // delete_all 未対応の旧バックエンドなど: グレーアウトのまま
    // 既知のIDを従来どおり1件ずつ裏で消す。
    void flushDeletes();
  }
}

// 全削除の確認に出す件数。サーバーの一覧応答は種別ごと最新20件
// までなので、20件に達しているときは実件数がさらに多い可能性が
// ある。分からないのに「20件」と断言せず「20件以上」と出す。
const SERVER_LIST_LIMIT = 20;
function deleteAllCountLabel(kind) {
  const n = kind === 'translate' ? translateAllIds.value.length : requests.value.length;
  return n >= SERVER_LIST_LIMIT ? `${SERVER_LIST_LIMIT}件以上` : `${n}件`;
}

// 読み込めなかった添付画像はリンクごと隠す。壊れた画像アイコンを
// 残さず、本文の表示はそのまま保つ。
function onAttachmentError(e) {
  const img = e.target;
  const link = img && typeof img.closest === 'function' ? img.closest('a') : null;
  if (link) link.style.display = 'none';
  else if (img) img.style.display = 'none';
}

// WebMCP: ブラウザの AI エージェント向けに読み取り専用のツールを登録する
// (対応していないブラウザでは何もしない)。アンマウントで登録を外す。
let webMcpController = null;

onMounted(async () => {
  webMcpController = registerWebMcpTools(createWebMcpTools({
    getSession: () => session.value,
    getSeen: () => seenMap.value,
  }));
  nowTimer = setInterval(() => { nowMs.value = Date.now(); }, 30_000);
  // scroll は泡立たないので capture で拾う (メッセージ欄の内部スクロール用)。
  document.addEventListener('scroll', updateAtLatest, { capture: true, passive: true });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', syncViewportHeight);
  syncViewportHeight();
  window.addEventListener('touchstart', onTouchStart, { passive: true });
  window.addEventListener('touchend', onTouchEnd, { passive: true });
  window.addEventListener('keydown', onDrawerKey);
  restoreDrafts();
  maybeCheckForNewVersion();
  window.addEventListener('popstate', onPopState);
  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('beforeunload', onBeforeUnload);
  document.addEventListener('visibilitychange', onVisibilityChange);
  // 一時アクセスリンクで開かれた場合は、保存済みセッションの
  // 有無にかかわらず交換を先に行う (成功時はセッションを更新)。
  const shareToken = parseShareTokenHash(window.location.hash);
  if (shareToken !== null) {
    await handleShareLogin(shareToken);
    return;
  }
  const initialId = routeThreadId();
  const initialRoute = readRoute();
  const saved = loadSession();
  if (saved) {
    session.value = saved;
    seenMap.value = loadSeen();
    // local-first PR3: 端末に保存した一覧があれば先に表示し、
    // サーバーへの取得は背景に回す (読み込み表示を出さない)。
    try {
      const localList = await loadLocalList();
      if (localList) {
        requests.value = localList;
        listLoadedOnce.value = true;
      }
    } catch { /* IndexedDB が使えなければ従来どおりサーバーの応答を待つ */ }
    if (initialId && session.value) {
      // 深リンク: 一覧の取得 (遅いことがある) を待たず、端末に
      // 保存した会話を先に開いて即表示する (最下部スクロール込み)。
      // 一覧と未送信キューは背景で処理する。
      if (initialRoute.model) groqModel.value = initialRoute.model;
      const opening = openThread(initialId, { push: false, engine: initialRoute.engine });
      void resumeOutbox();
      void loadList();
      await opening;
    } else if (session.value) {
      // 一覧の取得を待つ間に、利用者が先にタブや会話を押すことがある。
      // 画面遷移は必ず threadLoadSeq を進めるので、取得前後で値が
      // 変わっていたら、起動時の URL を上書きせず利用者の操作を残す。
      const navSeq = threadLoadSeq;
      await loadList();
      void resumeOutbox();
      if (threadLoadSeq !== navSeq) return;
      // URL が指す画面・選択状態で開き、現在の状態を URL へ
      // replaceState で反映する (パラメータ無しの /ai/ は翻訳画面)。
      await applyScreenRoute(initialRoute, { reloadList: false });
      syncUrl(false);
    }
  } else {
    // 未ログインならIDと画面・選択状態を保持し、ログイン完了後に開く。
    pendingThreadId = initialId;
    pendingRoute = initialRoute;
    renderSigninButton();
  }
});

onBeforeUnmount(() => {
  if (webMcpController) webMcpController.abort();
  webMcpController = null;
  resetManualRefresh();
  resetSidebarRefresh();
  if (copiedTimer) clearTimeout(copiedTimer);
  document.title = baseDocTitle;
  if (nowTimer) clearInterval(nowTimer);
  nowTimer = null;
  if (outboxWakeTimer) clearTimeout(outboxWakeTimer);
  outboxWakeTimer = null;
  document.removeEventListener('scroll', updateAtLatest, { capture: true });
  if (window.visualViewport) window.visualViewport.removeEventListener('resize', syncViewportHeight);
  document.documentElement.classList.remove('fixed-shell');
  document.documentElement.style.removeProperty('--app-h');
  window.removeEventListener('touchstart', onTouchStart);
  window.removeEventListener('touchend', onTouchEnd);
  window.removeEventListener('keydown', onDrawerKey);
  if (wideMql) {
    if (wideMql.removeEventListener) wideMql.removeEventListener('change', onWideChange);
    else if (wideMql.removeListener) wideMql.removeListener(onWideChange);
  }
  window.removeEventListener('popstate', onPopState);
  window.removeEventListener('hashchange', onHashChange);
  window.removeEventListener('beforeunload', onBeforeUnload);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  stopPolling();
  stopListPolling();
  stopTranslatePolling();
  closeLocalDb();
});
</script>

<template>
  <div v-if="updateAvailable" class="update-bar" role="status">
    <span>新しい版があります</span>
    <button type="button" class="update-bar-button" @click="applyAppUpdate">更新</button>
  </div>

  <nav class="site-nav">
    <a class="brand" :href="appBase" aria-label="トップへ移動" @click.prevent="goHome">
      <span class="brand-mark">智</span>
      <span class="brand-text">
        <span class="brand-name">AI</span>
      </span>
    </a>
    <span v-if="session" class="session-note">
      <span v-if="!twoPane && view === 'thread' && currentId" class="manual-refresh">
        <button
          class="ghost nav-refresh"
          type="button"
          :disabled="manualRefreshState === 'pending'"
          @click="onManualRefresh"
          :aria-label="manualRefreshState === 'pending' ? '更新中…' : '更新'"
          :title="manualRefreshState === 'pending' ? '更新中…' : '更新'"
        >
          <span class="manual-refresh-icon" aria-hidden="true"><span>{{ manualRefreshIcon }}</span></span>
          <span class="sr-only">{{ manualRefreshState === 'pending' ? '更新中…' : '更新' }}</span>
        </button>
        <span class="sr-only" role="status">{{ manualRefreshAnnouncement }}</span>
        <span v-if="manualRefreshState === 'failure'" class="manual-refresh-error" aria-hidden="true">{{ manualRefreshFailed }}</span>
      </span>
      <span class="nav-tabs" role="tablist" aria-label="画面切替">
        <button type="button" role="tab" :aria-selected="activeTab === 'translate'" :class="{ active: activeTab === 'translate' }" @click="goTab('translate')">翻訳</button>
        <button type="button" role="tab" :aria-selected="activeTab === 'requests'" :class="{ active: activeTab === 'requests' }" @click="goTab('requests')">依頼</button>
      </span>
      <button
        v-if="!twoPane && view === 'thread'"
        class="nav-menu"
        type="button"
        aria-label="依頼の一覧を開く"
        :aria-expanded="drawerOpen"
        @click="openDrawer"
      >☰<span v-if="unreadCount > 0" class="menu-badge" aria-label="未読あり">{{ unreadCount }}</span></button>
      <button class="nav-logout" type="button" @click="signOut">ログアウト</button>
    </span>
  </nav>

  <main class="chat-layout" :class="{ 'two-pane-main': twoPane }">
    <p v-if="session && bootError" class="error" role="alert">{{ bootError }}</p>

    <template v-if="!session">
      <section class="panel center signin-box">
        <template v-if="shareExchanging">
          <p class="meta"><span class="spinner"></span>読み込んでいます…</p>
        </template>
        <template v-else>
          <p>Googleログインが必要です。許可されたアカウントでサインインしてください。</p>
          <div ref="signinEl"></div>
          <p v-if="signingIn" class="meta">ログインしています…</p>
          <p v-if="googleScriptError" class="error">Googleログインを読み込めませんでした。通信環境を確認して、ページを再読み込みしてください。</p>
          <p v-if="bootError" class="error">{{ bootError }}</p>
        </template>
      </section>
    </template>

    <template v-else-if="view === 'translate'">
      <div class="translate-head">
        <span class="thread-title">翻訳</span>
      </div>
      <div class="engine-toggle" role="group" aria-label="相手のAIを選ぶ">
        <button
          type="button"
          class="engine-option"
          :class="{ active: translateEngine === 'instinct' }"
          :aria-pressed="translateEngine === 'instinct'"
          @click="translateEngine = 'instinct'"
        >Instinct<span class="engine-note">Slack経由・非同期</span></button>
        <button
          type="button"
          class="engine-option"
          :class="{ active: translateEngine === 'muse-slack' }"
          :aria-pressed="translateEngine === 'muse-slack'"
          @click="translateEngine = 'muse-slack'"
        >Muse<span class="engine-note">Slack経由・非同期</span></button>
        <button
          type="button"
          class="engine-option"
          :class="{ active: translateEngine === 'groq' }"
          :aria-pressed="translateEngine === 'groq'"
          @click="translateEngine = 'groq'"
        >Groq<span class="engine-note">即時応答</span></button>
      </div>
      <div v-if="translateEngine === 'groq'" class="model-select-row">
        <label class="model-select-label" for="translate-model-select">モデル</label>
        <select id="translate-model-select" :value="groqModel" @change="onGroqModelChange" class="model-select" aria-label="Groqのモデル">
          <option v-for="m in GROQ_MODELS" :key="m.value" :value="m.value">{{ m.label }}</option>
        </select>
      </div>
      <div class="translate-langbar">
        <select v-model="translateSource" class="translate-select translate-source-select" aria-label="原文の言語">
          <option :value="TRANSLATE_SOURCE_AUTO">言語を検出する</option>
          <option v-for="l in TRANSLATE_LANGS" :key="l.value" :value="l.value">{{ l.label }}</option>
        </select>
        <button type="button" class="swap-btn" aria-label="原文と訳先の言語を入れ替える" @click="swapTranslateLangs">⇄</button>
        <select v-model="translateTarget" class="translate-select translate-target-select" aria-label="訳先の言語">
          <option v-for="l in TRANSLATE_LANGS" :key="l.value" :value="l.value">{{ l.label }}</option>
        </select>
      </div>
      <p class="translate-detected" :class="{ 'is-empty': !(translateSource === TRANSLATE_SOURCE_AUTO && detectedLang) }" :aria-hidden="translateSource === TRANSLATE_SOURCE_AUTO && detectedLang ? null : 'true'">{{ translateSource === TRANSLATE_SOURCE_AUTO && detectedLang ? `検出：${translateLangLabel(detectedLang)}` : '\u00a0' }}</p>
      <div class="translate-panes">
        <textarea
          v-model="translateInput"
          class="translate-input"
          rows="8"
          placeholder="翻訳したい文章を貼る"
          :disabled="translateStatus === 'pending'"
        ></textarea>
        <div class="translate-output" aria-live="polite">
          <p v-if="translateStatus === 'pending'" class="meta"><span class="spinner"></span>翻訳中…</p>
          <p v-else-if="translateStatus === 'timeout'" class="error">10分経っても返信がありませんでした。もう一度お試しください。</p>
          <p v-else-if="translateStatus === 'error'" class="error">翻訳できませんでした。もう一度お試しください。</p>
          <p v-else-if="!translateOutput" class="meta translate-output-placeholder">訳文がここに表示されます</p>
          <template v-else>{{ translateOutput }}</template>
        </div>
      </div>
      <p v-if="sessionExpired" class="error" role="alert">ログインの有効期限が切れています。もう一度ログインしてください。入力した文は残ります。</p>
      <div v-else-if="sendCheckText" class="meta">
        <span role="status">{{ sendCheckText }}</span>
        <button v-if="sessionCheck !== 'checking' && !shareExchanging" class="ghost-btn session-check-retry" type="button" @click="retrySessionCheck">ログイン状態を確認</button>
      </div>
      <div class="translate-actions">
        <button
          class="primary-btn"
          type="button"
          :disabled="!canSend || translateStatus === 'pending' || !translateInput.trim()"
          @click="runTranslate"
        >{{ translateStatus === 'pending' ? '翻訳中…' : '翻訳する' }}</button>
      </div>
      <TranslateHistory
        :entries="translateHistory"
        :loading="translateHistoryLoading"
        :loaded-once="translateHistoryLoadedOnce"
        :error="translateHistoryError"
        :confirm-delete-all="confirmDeleteAllKind === 'translate'"
        :delete-all-count-label="deleteAllCountLabel('translate')"
        :confirm-delete-id="confirmDeleteId"
        :deleting-ids="pendingDeletes"
        @pick="applyHistoryEntry"
        @ask-delete="askDeleteFromHistory"
        @confirm-delete="doDelete"
        @cancel-delete="cancelDelete"
        @ask-delete-all="askDeleteAll('translate')"
        @confirm-delete-all="doDeleteAll('translate')"
        @cancel-delete-all="cancelDeleteAll"
      />
    </template>


    <div v-else class="requests-layout" :class="{ 'two-pane': twoPane, 'drawer-open': drawerOpen && !twoPane }">
      <div v-if="drawerOpen && !twoPane" class="drawer-backdrop" @click="closeDrawer"></div>
      <aside v-if="twoPane || drawerOpen" class="req-sidebar" :class="{ collapsed: twoPane && sidebarCollapsed, drawer: !twoPane }" aria-label="依頼の一覧">
        <div v-if="twoPane && sidebarCollapsed" class="side-rail">
          <button class="rail-btn" type="button" aria-label="一覧を開く" title="一覧を開く" @click="toggleSidebar">»</button>
          <button class="rail-btn rail-new" type="button" aria-label="新しい依頼" title="新しい依頼" @click="goNewRequest">＋</button>
          <button
            v-for="r in filteredRequests"
            :key="r.id"
            class="rail-item"
            :class="{ current: view === 'thread' && r.id === currentId, deleting: deletingIdSet.has(r.id) }"
            type="button"
            :title="displayTitle(r)"
            :aria-label="displayTitle(r)"
            :aria-current="view === 'thread' && r.id === currentId ? 'true' : null"
            :disabled="deletingIdSet.has(r.id)"
            @click="openThread(r.id)"
          >{{ railInitial(r) }}<span v-if="unreadIdSet.has(r.id)" class="unread-dot rail-dot"></span></button>
        </div>
        <template v-else>
      <p v-if="listError" class="error">{{ listError }}</p>
      <div v-if="sideStyled" class="side-head">
        <span class="side-title">依頼</span>
        <span v-if="unreadCount > 0" class="unread-pill">未読 {{ unreadCount }}</span>
        <span class="manual-refresh">
          <button class="ghost nav-refresh side-refresh" type="button" :disabled="sidebarRefreshState === 'pending'" :aria-label="sidebarRefreshState === 'pending' ? '更新中…' : '更新'" :title="sidebarRefreshState === 'pending' ? '更新中…' : '更新'" @click="onSidebarRefresh"><span class="manual-refresh-icon" aria-hidden="true"><span>{{ sidebarRefreshIcon }}</span></span><span class="sr-only">{{ sidebarRefreshState === 'pending' ? '更新中…' : '更新' }}</span></button>
          <span class="sr-only" role="status">{{ sidebarRefreshAnnouncement }}</span>
          <span v-if="sidebarRefreshState === 'failure'" class="manual-refresh-error" aria-hidden="true">{{ manualRefreshFailed }}</span>
        </span>
        <button v-if="twoPane" class="rail-btn side-toggle" type="button" aria-label="一覧を閉じる" title="一覧を閉じる" @click="toggleSidebar">«</button>
        <button v-else class="rail-btn drawer-close" type="button" aria-label="一覧を閉じる" @click="closeDrawer">✕</button>
      </div>
      <div class="list-new">
        <button class="primary-btn new-request" type="button" @click="goNewRequest">＋ 新しい依頼</button>
      </div>
      <input v-if="requests.length > 0" v-model="listQuery" class="list-search" type="search" placeholder="依頼を検索" aria-label="依頼を検索" />
      <div v-if="requests.length > 0" class="list-actions">
        <div v-if="confirmDeleteAllKind === 'chat'" class="delete-confirm">
          <p>すべての会話（{{ deleteAllCountLabel('chat') }}）を削除しますか？メッセージもすべて削除されます。</p>
          <div class="delete-confirm-actions">
            <button class="danger-btn" type="button" @click="doDeleteAll('chat')">すべて削除</button>
            <button class="ghost-btn" type="button" @click="cancelDeleteAll">キャンセル</button>
          </div>
        </div>
        <details v-else-if="sideStyled" class="list-menu">
          <summary aria-label="その他の操作">⋯</summary>
          <button class="danger-btn" type="button" @click="askDeleteAll('chat')">全削除</button>
        </details>
        <button v-else class="danger-btn" type="button" @click="askDeleteAll('chat')">全削除</button>
      </div>
      <div v-if="listLoading" class="meta list-loading" role="status" aria-busy="true">
        <p class="loading-line"><span class="spinner"></span>会話の一覧を読み込んでいます…</p>
        <div class="skeleton-cards" aria-hidden="true">
          <div v-for="n in 3" :key="n" class="skeleton-card"><span class="skeleton-bar skeleton-title"></span><span class="skeleton-bar skeleton-short"></span></div>
        </div>
      </div>
      <p v-else-if="requests.length === 0" class="meta">まだ会話がありません。「新しい依頼」から始められます。</p>
      <p v-else-if="filteredRequests.length === 0" class="meta">該当する依頼がありません。</p>
      <ul v-else class="request-list">
        <template v-for="row in listRows" :key="row.key">
        <li v-if="row.type === 'label'" class="list-group-label"><button type="button" class="group-toggle" :aria-expanded="!row.collapsed" @click="toggleGroup(row.label)">{{ row.collapsed ? '▸' : '▾' }} {{ row.label }}</button></li>
        <li v-else class="request-item" :class="{ current: sideStyled && view === 'thread' && row.r.id === currentId, deleting: deletingIdSet.has(row.r.id) }">
          <div v-if="deletingIdSet.has(row.r.id)" class="request-row-deleting">
            <button class="request-row" type="button" disabled aria-disabled="true">
              <span class="req-main">
                <span class="req-title">{{ displayTitle(row.r) }}</span>
                <span class="req-sub">
                  <span class="status-chip deleting">削除中</span>
                  <span class="engine-chip" :class="row.r.engine">{{ engineLabel(row.r.engine) }}</span>
                  <span>{{ formatDateTime(row.r.created_at) }}</span>
                  <span class="req-meta">往復 {{ row.r.round }}</span>
                </span>
              </span>
            </button>
          </div>
          <div v-else-if="confirmDeleteId === row.r.id" class="delete-confirm">
            <p>この会話を削除しますか？メッセージもすべて削除されます。</p>
            <div class="delete-confirm-actions">
              <button class="danger-btn" type="button" @click="doDelete(row.r.id)">本当に削除</button>
              <button class="ghost-btn" type="button" @click="cancelDelete">キャンセル</button>
            </div>
          </div>
          <template v-else>
            <button class="request-row" type="button" :aria-current="sideStyled && view === 'thread' && row.r.id === currentId ? 'true' : null" @click="openThread(row.r.id)">
              <span v-if="unreadIdSet.has(row.r.id)" class="unread-dot" aria-label="未読の返信"></span>
              <span class="req-main">
                <span class="req-title">{{ displayTitle(row.r) }}</span>
                <span class="req-sub">
                  <span class="status-chip" :class="waitChip(row.r).kind">{{ waitChip(row.r).label }}</span>
                  <span class="engine-chip" :class="row.r.engine">{{ engineLabel(row.r.engine) }}</span>
                  <span>{{ formatDateTime(row.r.created_at) }}</span>
                  <span class="req-meta">往復 {{ row.r.round }}</span>
                </span>
              </span>
            </button>
            <details v-if="sideStyled" class="row-menu">
              <summary aria-label="この依頼の操作" title="この依頼の操作">⋯</summary>
              <div class="row-menu-items">
                <button v-if="row.r.engine !== 'group'" class="ghost-btn" type="button" @click="renameFromList(row.r, $event)">名前を変更</button>
                <button class="danger-btn" type="button" @click="askDeleteFromList(row.r)">削除</button>
              </div>
            </details>
            <template v-else>
              <button v-if="row.r.engine !== 'group'" class="ghost-btn" type="button" @click="renameFromList(row.r, $event)">名前を変更</button>
              <button class="danger-btn" type="button" @click="askDeleteFromList(row.r)">削除</button>
            </template>
          </template>
        </li>
        </template>
      </ul>
            </template>
      </aside>
      <div v-if="view === 'thread'" class="req-pane">
    <template v-if="currentId && currentEngine === 'group'">
      <GroupChat v-if="groupAvailable" :session-token="session.token" :group-id="currentId" @unauthorized="handleAuthFailure" />
      <p v-else class="meta" role="status">{{ sessionCheck === 'checking' ? '接続を確認しています…' : 'この環境ではグループを利用できません。' }}</p>
    </template>
    <div v-else class="thread-screen" :class="{ 'new-request-screen': !currentId }">
      <div class="thread-head">
        <span class="thread-title">{{ currentId ? title : '新しい依頼' }}</span>
        <span v-if="currentId" class="engine-chip" :class="currentEngine">{{ engineLabel(currentEngine) }}</span>
        <span v-if="threadWaitChip" class="status-chip thread-status" :class="threadWaitChip.kind">{{ threadWaitChip.label }}</span>
        <div
          class="thread-meter"
          :class="{ warn: threadMeter.warn }"
          role="status"
          title="トークン数はメッセージ本文からの推定です（添付は含みません）。Groq のコストは無料枠利用のため有料単価での換算です。"
        >
          <span>{{ threadMeter.contextLabel }}</span>
          <span>{{ threadMeter.costLabel }}</span>
          <span>{{ threadMeter.elapsedLabel }}</span>
        </div>
      </div>
      <div v-if="currentId && (editingTitle || confirmDeleteId === currentId)" class="thread-actions">
        <template v-if="editingTitle">
          <input
            v-model="titleDraft"
            class="title-input"
            type="text"
            maxlength="100"
            placeholder="会話の名前（空でクリア）"
            :disabled="savingTitle"
            @keydown.enter.prevent="saveTitle"
            @keydown.esc.prevent="cancelEditTitle"
          />
          <button class="ghost-btn" type="button" :disabled="savingTitle" @click="saveTitle">{{ savingTitle ? '保存中…' : '保存' }}</button>
          <button class="ghost-btn" type="button" :disabled="savingTitle" @click="cancelEditTitle">キャンセル</button>
        </template>
        <div v-else-if="confirmDeleteId === currentId" class="delete-confirm">
          <p>この会話を削除しますか？メッセージもすべて削除されます。</p>
          <div class="delete-confirm-actions">
            <button class="danger-btn" type="button" @click="doDelete(currentId)">本当に削除</button>
            <button class="ghost-btn" type="button" @click="cancelDelete">キャンセル</button>
          </div>
        </div>
      </div>
      <p v-if="threadError" class="error">{{ threadError }}</p>
      <p v-if="currentDeleting" class="meta deleting-note" role="status">この会話は削除中です。サーバーで削除され次第、一覧から消えます。</p>
      <div v-if="currentFailedSend" class="send-failed" role="alert">
        <p class="send-failed-text"><strong>送信できませんでした。</strong>{{ currentFailedSend.reason }}<template v-if="!currentFailedSend.tooLong"> 入力欄には文を残してあります。</template></p>
        <button v-if="!currentFailedSend.tooLong" class="primary-btn send-retry" type="button" :disabled="!canSendChat || sending || threadLoading" @click="resendFailed">再送</button>
      </div>
      <div v-if="threadLoading" class="meta thread-loading" role="status" aria-busy="true">
        <p class="loading-line"><span class="spinner"></span>会話を読み込んでいます…</p>
        <div class="skeleton-cards" aria-hidden="true">
          <div class="skeleton-card skeleton-in"><span class="skeleton-bar"></span><span class="skeleton-bar skeleton-short"></span></div>
          <div class="skeleton-card skeleton-out"><span class="skeleton-bar skeleton-short"></span></div>
        </div>
      </div>
      <div v-else class="messages">
        <template v-for="(m, i) in displayMessages" :key="m.key">
        <div v-if="m.sep" class="date-sep" role="separator"><span>{{ m.sep }}</span></div>
        <div class="bubble" :class="[m.direction, { 'send-pending': m.sendState }]">
          <div v-if="m.html !== null" class="md-body" v-html="m.html"></div>
          <template v-else>{{ m.text }}</template><span class="bubble-meta">{{ formatDateTime(m.at) }}
            <span v-if="m.sendState" class="status-chip pending bubble-send-status" role="status">{{ m.sendState }}</span>
          </span>
          <div v-if="m.direction === 'in'" class="bubble-actions">
            <button class="bubble-quote" type="button" @click="quoteReply(m)">引用して返信</button>
            <button class="copy-btn" type="button" :aria-label="'この返信をコピー'" @click="copyReply(m, i)">{{ copiedIndex === i ? 'コピーしました' : 'コピー' }}</button>
          </div>
          <span v-if="m.attachments && m.attachments.length" class="bubble-attachments">
            <template v-for="(a, j) in m.attachments" :key="j">
              <iframe
                v-if="isVideoAttachment(a)"
                class="attachment-video"
                :src="drivePreviewUrl(a.fileId)"
                :title="a.name || '添付動画'"
                allow="autoplay"
                allowfullscreen
              ></iframe>
              <a
                v-else
                class="attachment-link"
                :href="a.url"
                target="_blank"
                rel="noopener"
              ><img
                class="attachment-img"
                :src="a.url"
                :alt="a.name || '添付画像'"
                loading="lazy"
                @error="onAttachmentError"
              /></a>
            </template>
          </span>
        </div>
        </template>
      </div>
      <p v-if="waitingForReply" class="pending-note"><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>返信を待っています（目安1〜2分、最大10分）</p>
      <p v-if="currentStatus === 'timeout' && !threadLoading" class="error">返信がまだ届いていません。届き次第、ここに表示されます。</p>
      <div v-if="!currentId" class="engine-toggle" role="group" aria-label="相手のAIを選ぶ">
        <button
          v-for="engine in chatOptionKeys"
          :key="engine"
          type="button"
          class="engine-option"
          :class="{ active: newEngine === engine }"
          :aria-pressed="newEngine === engine"
          @click="newEngine = engine"
        >{{ chatOptions[engine].label }}<span class="engine-note">{{ chatOptions[engine].note }}</span></button>
      </div>
      <div v-if="effectiveEngine === 'groq'" class="model-select-row">
        <label class="model-select-label" for="chat-model-select">モデル</label>
        <select id="chat-model-select" :value="groqModel" @change="onGroqModelChange" class="model-select" aria-label="Groqのモデル">
          <option v-for="m in GROQ_MODELS" :key="m.value" :value="m.value">{{ m.label }}</option>
        </select>
      </div>
      <form class="composer" @submit.prevent="send" @dragover.prevent @drop.prevent="onComposerDrop">
        <!-- 最新へ: 画面ではなく composer に基準を取る。iOS でキーボードが
             開くと fixed の bottom はレイアウトビューポート基準のまま
             (見た目の中央に浮いて入力欄に重なる) ため、sticky の
             composer 直上に絶対配置する。 -->
        <button v-if="!atLatest && displayMessages.length > 0" class="to-latest" type="button" aria-label="最新へ" @click="scrollToLatest">↓ 最新へ</button>
        <div v-if="canAttach && attachments.length" class="attach-preview">
          <div
            v-for="a in attachments"
            :key="a.key"
            class="attach-thumb"
            :class="{ uploading: a.uploading, failed: !a.uploading && !!a.error }"
          >
            <video v-if="a.kind === 'video' && a.previewUrl" class="attach-video" :src="a.previewUrl" controls muted playsinline></video>
            <img v-else-if="a.thumb" :src="a.thumb" :alt="a.name" />
            <span v-if="a.uploading && a.compressing" class="attach-status">圧縮中… {{ a.compressPercent }}%</span>
            <span v-else-if="a.uploading" class="attach-status">送信中…<template v-if="a.progress"> {{ a.progress.done }}/{{ a.progress.total }}</template></span>
            <span v-else-if="a.error" class="attach-status">失敗</span>
            <button type="button" class="attach-remove" :aria-label="a.name + ' の添付を取り消す'" @click="removeAttachment(a)">×</button>
          </div>
        </div>
        <p v-if="effectiveEngine === 'duet' && !duetAvailable" class="meta" role="status">Duetの接続を確認できないため送信できません。入力した文は残ります。</p>
        <p v-if="effectiveEngine === 'group' && !groupAvailable" class="meta" role="status">グループの接続を確認できないため送信できません。入力した文は残ります。</p>
        <p v-if="attachError" class="error attach-error" role="status">{{ attachError }}</p>
        <p v-if="sessionExpired" class="error" role="alert">ログインの有効期限が切れています。ログアウトして、もう一度ログインしてから送信してください。入力した文は残ります。</p>
        <div v-else-if="sendCheckText" class="meta">
          <span role="status">{{ sendCheckText }}</span>
          <button v-if="sessionCheck !== 'checking' && !shareExchanging" class="ghost-btn session-check-retry" type="button" @click="retrySessionCheck">ログイン状態を確認</button>
        </div>
        <div v-if="mentionPick && mentionList.length" class="mention-picker" role="listbox" aria-label="メンション候補">
          <button v-for="(name, i) in mentionList" :key="name" type="button" role="option"
            :aria-selected="i === mentionPick.index" :class="{ active: i === mentionPick.index }"
            @mousedown.prevent="pickMention(name)">{{ '@' + name }}</button>
        </div>
        <textarea ref="composerTextareaEl" v-model="draft" rows="2" :placeholder="sessionExpired ? 'ログインの有効期限が切れています' : composerPlaceholder" :disabled="sending || threadLoading || sessionExpired" @input="resizeComposer(); updateMentionPick()" @click="updateMentionPick" @keydown="onComposerKeydown" @blur="mentionPick = null" @paste="onComposerPaste"></textarea>
        <div class="composer-actions">
          <button
            v-if="canAttach"
            type="button"
            class="ghost-btn attach-btn"
            aria-label="画像や動画を添付"
            title="画像や動画を添付 (4件まで・動画は1本100MBまで)"
            :disabled="!canSendChat || sending || threadLoading || attachments.length >= ATTACH_MAX_COUNT"
            @click="onAttachButtonClick"
          ><svg class="attach-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg></button>
          <input
            ref="attachInputEl"
            type="file"
            class="attach-input"
            accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
            multiple
            tabindex="-1"
            @change="onAttachInputChange"
          />
          <label v-if="isWide" class="enter-toggle" title="オンのとき Enter で送信、Shift+Enter で改行。オフにすると Enter で改行、Ctrl/⌘+Enter で送信。">
            <input type="checkbox" :checked="enterSends" @change="setEnterSends($event.target.checked)" />
            <span>Enterで送信</span>
          </label>
          <span v-if="isWide" class="enter-hint">{{ enterSends ? 'Shift+Enterで改行' : 'Ctrl/⌘+Enterで送信' }}</span>
          <span v-if="draftLength > 0" class="draft-count" :class="{ over: draftTooLong }" role="status">{{ draftLength.toLocaleString('ja-JP') }} / {{ draftLimit.toLocaleString('ja-JP') }}<template v-if="draftTooLong">(超過。分けて送ってください)</template></span>
          <button class="primary-btn" type="submit" :disabled="!canSendChat || sending || threadLoading || attachmentsUploading || !draft.trim() || draftTooLong">{{ sending ? '送信中…' : '送信' }}</button>
        </div>
      </form>
    </div>

      </div>
    </div>

    <footer class="site-footer">
      <div class="foot-links">
        <a href="https://freddiefujiwara.com/" target="_blank" rel="noopener">トップ <span class="arr">↗</span></a>
      </div>
      <details v-if="session && session.role === 'owner'" class="share-link-box panel">
        <summary class="share-link-title">一時アクセスリンク</summary>
        <p class="share-link-desc">ログイン不要で1か月間このページを使えるURLを発行します。新しいURLを発行すると、前のURLは無効になります。この画面を閉じると発行したURLは再表示できません。</p>
        <p v-if="issuedShareLink && issuedShareLinkExpiresAt" class="share-link-status">有効なリンクがあります（{{ formatDateTime(issuedShareLinkExpiresAt) }} まで）。</p>
        <div v-if="confirmIssueShareLink" class="delete-confirm share-link-confirm">
          <p>新しいリンクを発行すると、いまのリンクは使えなくなります。発行しますか？</p>
          <div class="delete-confirm-actions">
            <button class="ghost-btn" type="button" :disabled="issuingShareLink" @click="onIssueShareLink">{{ issuingShareLink ? '発行中...' : '発行する' }}</button>
            <button class="ghost-btn" type="button" :disabled="issuingShareLink" @click="confirmIssueShareLink = false">キャンセル</button>
          </div>
        </div>
        <button
          v-else
          class="ghost-btn"
          type="button"
          @click="confirmIssueShareLink = true"
        >{{ issuedShareLink ? '新しいURLを発行し直す' : '1か月間有効なURLを発行' }}</button>
        <div v-if="issuedShareLink" class="share-link-result">
          <input
            ref="shareLinkInputEl"
            class="share-link-input"
            type="text"
            readonly
            :value="issuedShareLink"
            aria-label="一時アクセスリンクのURL"
            @focus="$event.target.select()"
          />
          <button class="ghost-btn" type="button" @click="copyIssuedShareLink">{{ shareLinkCopied ? 'コピーしました' : 'URLをコピー' }}</button>
          <p class="share-link-note">この URL を表示できるのは発行直後だけです（サーバーには控えがありません）。必要な場合は今のうちにコピーして控えてください。</p>
        </div>
        <p v-if="shareLinkError" class="error" role="status">{{ shareLinkError }}</p>
      </details>
      <p class="copy">© {{ year }} freddiefujiwara.com</p>
    </footer>
  </main>
</template>
