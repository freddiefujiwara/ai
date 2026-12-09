// 動画を送る前にブラウザ側で縮める。待ち時間の大半は「大きい動画を
// 送る時間」と「サーバーが Drive に中継する時間」で、どちらもサイズに
// 比例するので、送る前に小さくするのが一番効く。
//
// 段階は順に試し、だめなら次へ落とす。どの段階でも失敗や非対応なら
// 最後は元のファイルをそのまま返す (元の動画は決して失わない):
//   1. WebCodecs (mediabunny)   iOS Safari 16.4+ で映像、26+ で音声の再エンコード
//   2. ffmpeg.wasm              config.js に読み込み先がある時だけ
//   3. 元の動画のまま送る
// 閾値より小さい動画は縮めない。

import { FFMPEG_CORE_URL, FFMPEG_WASM_URL } from '../config.js';

// これ以上のサイズの動画だけ縮める。
export const VIDEO_COMPRESS_THRESHOLD_BYTES = 30 * 1024 * 1024;
// 縮め方。画面録画は動きが少ないので 2Mbps でも文字が読める。
export const VIDEO_COMPRESS_MAX_LONG_EDGE = 1920;
export const VIDEO_COMPRESS_BITRATE = 2000000;
export const VIDEO_COMPRESS_MAX_FPS = 30;
// 結果が元の90%未満になった時だけ採用する (大きくなる/ほぼ同じなら元を送る)。
export const VIDEO_COMPRESS_MIN_GAIN = 0.9;

export function shouldCompressVideo(file) {
  return !!file && Number(file.size || 0) >= VIDEO_COMPRESS_THRESHOLD_BYTES;
}

// 出力は H.264 の MP4。拡張子だけ .mp4 に直す。
export function compressedName(name) {
  const base = String(name || 'video').replace(/\.[^./\\]+$/, '') || 'video';
  return `${base}.mp4`;
}

function isSmaller(original, out) {
  return !!out && out.size > 0 && out.size < original.size * VIDEO_COMPRESS_MIN_GAIN;
}

// 段階 1: WebCodecs。使えない・非対応コーデック・映像が出力に
// 残らない場合は null (理由を error に入れて throw する)。
export async function compressWithWebCodecs(file, { onProgress } = {}) {
  if (typeof globalThis.VideoEncoder !== 'function' || typeof globalThis.VideoDecoder !== 'function') {
    throw new Error('webcodecs_unsupported');
  }
  const {
    Input, Output, BlobSource, BufferSource, BufferTarget, Conversion, Mp4OutputFormat, MP4, QTFF, WEBM,
  } = await import('mediabunny');
  const input = new Input({
    source: new BlobSource(file),
    formats: [MP4, QTFF, WEBM],
  });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('no_video_track');
  const w = track.displayWidth;
  const h = track.displayHeight;
  const scale = Math.min(1, VIDEO_COMPRESS_MAX_LONG_EDGE / Math.max(w, h));
  const video = {
    codec: 'avc',
    bitrate: VIDEO_COMPRESS_BITRATE,
    frameRate: VIDEO_COMPRESS_MAX_FPS,
    forceTranscode: true,
  };
  if (scale < 1) {
    // H.264 は偶数サイズが安全。
    video.width = Math.max(2, Math.round((w * scale) / 2) * 2);
    video.height = Math.max(2, Math.round((h * scale) / 2) * 2);
    video.fit = 'contain';
  }
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  // 音声は触らない (iPhone の画面録画は AAC なので MP4 にそのまま入る)。
  const conversion = await Conversion.init({ input, output, video });
  if (!conversion.isValid) throw new Error('conversion_invalid');
  if (conversion.discardedTracks.some((d) => d.track && d.track.type === 'video')) {
    throw new Error('video_track_discarded');
  }
  if (onProgress) conversion.onProgress = (p) => onProgress(Math.min(1, Math.max(0, p)));
  await conversion.execute();
  const buffer = output.target.buffer;
  if (!buffer || !buffer.byteLength) throw new Error('empty_output');
  // 出力に映像が本当に入っているか確かめる (映像なしのMP4を成功扱いにしない)。
  const check = new Input({ source: new BufferSource(buffer), formats: [MP4] });
  if (!(await check.getPrimaryVideoTrack())) throw new Error('output_has_no_video');
  return new File([buffer], compressedName(file.name), { type: 'video/mp4' });
}

// 段階 2: ffmpeg.wasm。読み込み先 (config.js) が空なら使わない。
export async function compressWithFfmpeg(file, { onProgress } = {}) {
  if (!FFMPEG_CORE_URL || !FFMPEG_WASM_URL) throw new Error('ffmpeg_not_configured');
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const ff = new FFmpeg();
  if (onProgress) ff.on('progress', ({ progress }) => onProgress(Math.min(1, Math.max(0, progress))));
  await ff.load({ coreURL: FFMPEG_CORE_URL, wasmURL: FFMPEG_WASM_URL });
  try {
    await ff.writeFile('in', new Uint8Array(await file.arrayBuffer()));
    const code = await ff.exec([
      '-i', 'in',
      '-vf', `scale='if(gt(iw,ih),min(${VIDEO_COMPRESS_MAX_LONG_EDGE},iw),-2)':'if(gt(iw,ih),-2,min(${VIDEO_COMPRESS_MAX_LONG_EDGE},ih))',fps=${VIDEO_COMPRESS_MAX_FPS}`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', String(VIDEO_COMPRESS_BITRATE),
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', 'out.mp4',
    ]);
    if (code !== 0) throw new Error('ffmpeg_failed');
    const data = await ff.readFile('out.mp4');
    if (!data || !data.length) throw new Error('empty_output');
    return new File([data], compressedName(file.name), { type: 'video/mp4' });
  } finally {
    try { ff.terminate(); } catch (e) { /* 終了済み */ }
  }
}

export const COMPRESS_ENGINES = [
  { id: 'webcodecs', run: compressWithWebCodecs },
  { id: 'ffmpeg', run: compressWithFfmpeg },
];

// 段階 1 -> 2 -> 元のまま。戻り値は常に { file, method, attempts }。
// method: 'webcodecs' | 'ffmpeg' | 'original'。attempts は各段階の結果
// (失敗理由つき) で、デバッグ用。onStage(id) は段階の開始、
// onProgress(0..1) は縮小の進み具合。
export async function compressVideo(file, { onProgress, onStage, engines = COMPRESS_ENGINES } = {}) {
  const attempts = [];
  if (!shouldCompressVideo(file)) {
    return { file, method: 'original', attempts: [{ id: 'skip', ok: false, reason: 'below_threshold' }] };
  }
  for (const engine of engines) {
    try {
      if (onStage) onStage(engine.id);
      const out = await engine.run(file, { onProgress });
      if (!isSmaller(file, out)) {
        attempts.push({ id: engine.id, ok: false, reason: 'not_smaller' });
        continue;
      }
      attempts.push({ id: engine.id, ok: true });
      return { file: out, method: engine.id, attempts };
    } catch (e) {
      attempts.push({ id: engine.id, ok: false, reason: String((e && e.message) || e) });
    }
  }
  return { file, method: 'original', attempts };
}
