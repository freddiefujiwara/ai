// 入力中テキストの下書き退避。
// 新版バナーの「更新」や通常の再読み込みで再読み込みされても、
// 入力中だった文が消えないよう、再読み込みの直前に sessionStorage
// へ退避し、起動時に一度だけ復元する。sessionStorage は同じタブの
// 再読み込みでは残り、タブを閉じれば消える性質のため、次回の
// 通常起動で古い下書きが蘇ることはない。localStorage には残さない。
// キーは session.js と同じく本番とステージングで分ける
// (sessionStorage も同一オリジン内ではパスをまたいで共有される)。
import { isStagingBuild } from '../staging-banner.js';

export function draftKey(env) {
  return isStagingBuild(env) ? 'ai:draft:v1:staging' : 'ai:draft:v1';
}

function asText(value) {
  return typeof value === 'string' ? value : '';
}

// 会話ごとの下書き ({ 会話ID または '__new__': 文 })。空の文は捨てる。
function asDraftMap(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && v) out[k] = v;
  }
  return out;
}

// 下書きを退避する。退避する文が何も無ければ、前の退避が残らない
// ようキー自体を消す (送信完了で入力が空になった場合も、ここを
// 通れば退避は消える)。saved フラグが復元の条件で、フラグの無い
// データは復元対象にしない。
export function saveDrafts(drafts, storage = sessionStorage, env) {
  try {
    const translateInput = asText(drafts && drafts.translateInput);
    const draft = asText(drafts && drafts.draft);
    const convDrafts = asDraftMap(drafts && drafts.convDrafts);
    if (!translateInput && !draft && Object.keys(convDrafts).length === 0) {
      storage.removeItem(draftKey(env));
      return;
    }
    storage.setItem(
      draftKey(env),
      JSON.stringify({
        saved: true,
        translateInput,
        draft,
        convDrafts,
        path: asText(drafts && drafts.path),
      })
    );
  } catch {
    // 退避できなくても、その場の入力自体は使える。
  }
}

// 退避済みの下書きを取り出す。取り出したらキーは消す (復元は
// 一度きりで、次回起動で同じ下書きが再び出ることはない)。
// 退避が無い・壊れている・フラグが無い場合は null。
export function takeDrafts(storage = sessionStorage, env) {
  try {
    const raw = storage.getItem(draftKey(env));
    if (!raw) return null;
    storage.removeItem(draftKey(env));
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.saved !== true) return null;
    return {
      translateInput: asText(parsed.translateInput),
      draft: asText(parsed.draft),
      convDrafts: parsed.convDrafts === undefined ? null : asDraftMap(parsed.convDrafts),
      path: asText(parsed.path),
    };
  } catch {
    return null;
  }
}

// 退避を破棄する (ログアウト時)。復元はしない。
export function clearDrafts(storage = sessionStorage, env) {
  try {
    storage.removeItem(draftKey(env));
  } catch {
    // 消せなくても致命的ではない。
  }
}
