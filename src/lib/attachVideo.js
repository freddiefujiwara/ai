// 添付動画のブラウザ側の検証。選択・ドロップされた動画が
// アップロードに適した形 (MP4/MOV/WebM、1本100MBまで、
// 1メッセージ1本) かを調べる。画像と違ってブラウザ側での
// 縮小・再エンコードはしない (重く不安定なため)。サイズ・形式は
// ここで弾き、サーバー側の上限 (100MB・1本) と同じ規則にする。
//
// 100MBは1回のPOSTでは送れない。GASのウェブアプリの受信上限は
// 実測で約50MB (45MBは到達・60MBは拒否) で、base64はデータを
// 4/3倍に膨らませるため、100MBだと約133MBのボディになる。
// そのため動画は VIDEO_CHUNK_BYTES ごとのスライスに切って順に
// 送り (api.js の uploadVideo)、サーバー側で結合する。

import { readAsDataURL, dataUrlToBase64 } from './attachImage.js';

export const VIDEO_ALLOWED_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
export const VIDEO_MAX_COUNT = 1;
export const VIDEO_MAX_BYTES = 100 * 1024 * 1024;
// 1スライス8MiB → base64で約11MB。受信上限に余裕があり、
// 遅い回線でも1リクエストがタイムアウトしにくい大きさ。
export const VIDEO_CHUNK_BYTES = 8 * 1024 * 1024;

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
// 全体を一度に読むので小さい動画・テスト用。実際のアップロードは
// sliceVideo + uploadVideo (api.js) の分割経路を使う。
export async function prepareVideo(file) {
  if (!isAttachableVideo(file)) throw new Error('unsupported_type');
  if (file.size > VIDEO_MAX_BYTES) throw new Error('too_large');
  return {
    name: String((file && file.name) || 'video'),
    contentType: String(file.type).toLowerCase(),
    dataBase64: dataUrlToBase64(await readAsDataURL(file)),
  };
}

// file を VIDEO_CHUNK_BYTES ごとの Blob の列に切る。各スライスは
// 読み出し時にだけ base64 化するので、100MB全体を文字列として
// 同時にメモリに持たないですむ。
export function sliceVideo(file) {
  const size = Math.max(1, Number((file && file.size) || 0));
  const chunks = [];
  for (let start = 0; start < size; start += VIDEO_CHUNK_BYTES) {
    chunks.push(file.slice(start, Math.min(start + VIDEO_CHUNK_BYTES, size)));
  }
  return chunks;
}

// 1スライスを base64 に読み出す。
export async function readVideoChunk(blob) {
  return dataUrlToBase64(await readAsDataURL(blob));
}
