// 添付動画のブラウザ側の検証。選択・ドロップされた動画が
// アップロードに適した形 (MP4/MOV/WebM、1本30MBまで、
// 1メッセージ1本) かを調べ、通ったものを base64 に読み出す。
// 画像と違ってブラウザ側での縮小・再エンコードはしない
// (重く不安定なため)。サイズ・形式はここで弾き、サーバー側の
// 上限 (30MB・1本) と同じ規則にする。

import { readAsDataURL, dataUrlToBase64 } from './attachImage.js';

export const VIDEO_ALLOWED_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
export const VIDEO_MAX_COUNT = 1;
export const VIDEO_MAX_BYTES = 30 * 1024 * 1024;

export function isAttachableVideo(file) {
  return !!file && VIDEO_ALLOWED_TYPES.includes(String(file.type || '').toLowerCase());
}

// サーバーから返る添付が動画かどうか。動画対応より前に保存された
// 添付は contentType を持たず、すべて画像として扱う。
export function isVideoAttachment(a) {
  return !!a && String(a.contentType || '').toLowerCase().startsWith('video/');
}

// Drive の埋め込みプレーヤー (iframe) の URL。共有は
// ANYONE_WITH_LINK なのでログイン不要で再生できる。
export function drivePreviewUrl(fileId) {
  return 'https://drive.google.com/file/d/' + encodeURIComponent(String(fileId || '')) + '/preview';
}

// 作曲家の送信前プレビュー用の object URL。使えない環境
// (jsdom 等) では空文字を返し、プレビューなしで進める。
export function videoPreviewUrl(file) {
  try {
    return URL.createObjectURL(file);
  } catch (err) {
    return '';
  }
}

// file をアップロード用の { name, contentType, dataBase64 } にする。
export async function prepareVideo(file) {
  if (!isAttachableVideo(file)) throw new Error('unsupported_type');
  if (file.size > VIDEO_MAX_BYTES) throw new Error('too_large');
  return {
    name: String((file && file.name) || 'video'),
    contentType: String(file.type).toLowerCase(),
    dataBase64: dataUrlToBase64(await readAsDataURL(file)),
  };
}
