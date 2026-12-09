// 添付動画の検証 (許可タイプ・サイズ・1本制限の定数) のテスト。
// FileReader の実読み出しは小さいダミーファイルで確かめる。
import { describe, it, expect } from 'vitest';
import {
  isAttachableVideo, isVideoAttachment, drivePreviewUrl, prepareVideo,
  sliceVideo, readVideoChunk,
  VIDEO_ALLOWED_TYPES, VIDEO_MAX_COUNT, VIDEO_MAX_BYTES, VIDEO_CHUNK_BYTES,
} from '../src/lib/attachVideo.js';

describe('attachVideo', () => {
  it('allows mp4/quicktime/webm only, case-insensitively', () => {
    expect(VIDEO_MAX_COUNT).toBe(1);
    expect(VIDEO_MAX_BYTES).toBe(100 * 1024 * 1024);
    // 分割アップロード: 8MiB/スライス → base64 で約11MB、
    // GAS の受信上限 (実測45MBは通る) に十分収まる。
    expect(VIDEO_CHUNK_BYTES).toBe(8 * 1024 * 1024);
    expect(VIDEO_ALLOWED_TYPES).toContain('video/quicktime');
    expect(isAttachableVideo({ type: 'video/mp4' })).toBe(true);
    expect(isAttachableVideo({ type: 'VIDEO/WEBM' })).toBe(true);
    expect(isAttachableVideo({ type: 'video/quicktime' })).toBe(true);
    expect(isAttachableVideo({ type: 'image/png' })).toBe(false);
    expect(isAttachableVideo({ type: 'video/avi' })).toBe(false);
    expect(isAttachableVideo({ type: '' })).toBe(false);
    expect(isAttachableVideo(null)).toBe(false);
  });

  it('detects video attachments from the server payload', () => {
    expect(isVideoAttachment({ contentType: 'video/mp4' })).toBe(true);
    // 動画対応より前の添付は contentType を持たず画像扱い。
    expect(isVideoAttachment({ url: 'https://lh3.googleusercontent.com/d/x' })).toBe(false);
    expect(isVideoAttachment({ contentType: 'image/png' })).toBe(false);
    expect(isVideoAttachment(null)).toBe(false);
  });

  it('builds the Drive embed player URL from the file id', () => {
    expect(drivePreviewUrl('abc123')).toBe('https://drive.google.com/file/d/abc123/preview');
  });

  it('prepares a small video as-is with its base64 body', async () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' });
    const out = await prepareVideo(file);
    expect(out.name).toBe('clip.mp4');
    expect(out.contentType).toBe('video/mp4');
    expect(out.dataBase64).toBeTruthy();
  });

  it('slices a video into 8MiB pieces', () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(file, 'size', { value: VIDEO_CHUNK_BYTES * 2 + 1 });
    file.slice = (start, end) => ({ start, end });
    const chunks = sliceVideo(file);
    expect(chunks).toEqual([
      { start: 0, end: VIDEO_CHUNK_BYTES },
      { start: VIDEO_CHUNK_BYTES, end: VIDEO_CHUNK_BYTES * 2 },
      { start: VIDEO_CHUNK_BYTES * 2, end: VIDEO_CHUNK_BYTES * 2 + 1 },
    ]);
    expect(sliceVideo(file).length).toBe(3);
    const small = new File([new Uint8Array([1])], 's.mp4', { type: 'video/mp4' });
    expect(sliceVideo(small).length).toBe(1);
  });

  it('reads a slice back as base64', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' });
    const b64 = await readVideoChunk(blob);
    expect(b64).toBeTruthy();
    expect(typeof b64).toBe('string');
  });

  it('rejects unsupported types and videos over 100MB', async () => {
    const pdf = new File([new Uint8Array([1])], 'doc.pdf', { type: 'application/pdf' });
    await expect(prepareVideo(pdf)).rejects.toThrow('unsupported_type');
    const big = new File([new Uint8Array([1])], 'big.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: VIDEO_MAX_BYTES + 1 });
    await expect(prepareVideo(big)).rejects.toThrow('too_large');
  });
});
