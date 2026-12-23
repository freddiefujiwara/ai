// データAPI(ai-gas の /exec)のURL。
// ビルド時に CI がシークレット API の値で "<API>" を置換する(他のアプリと同じ方式)。
const RAW = '<API>';

/* v8 ignore next -- CI replaces <API> with the real URL at build time */
export const API_URL = RAW.startsWith('http') ? RAW : '';

// Google Sign-In 用の OAuth 2.0 Web クライアントID。
// tweet / health と同じクライアント (公開リポジトリで公開済みの値)。
// 許可アカウントの判定はクライアント側では行わず、ai-gas が
// IDトークンの検証とメール確認をサーバー側で行う。
export const GOOGLE_CLIENT_ID =
  '728154182351-5ribj1diqcp8jpfo3rnqk9rei1aka98t.apps.googleusercontent.com';

// 動画をブラウザで縮める段階 2 (ffmpeg.wasm) の読み込み先。
// 空のままなら段階 2 は使わず、段階 1 (WebCodecs) が使えない/失敗した
// ときは元の動画をそのまま送る。ffmpeg-core.js / ffmpeg-core.wasm
// (約31MB) をどこに置くかは未決定のため、既定では無効。
export const FFMPEG_CORE_URL = '';
export const FFMPEG_WASM_URL = '';
