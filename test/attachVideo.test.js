// 添付動画の検証 (許可タイプ・サイズ・1本制限の定数) のテスト。
// FileReader の実読み出しは小さいダミーファイルで確かめる。
import { describe, it, expect } from 'vitest';
import {
  isAttachableVideo, isVideoAttachment, drivePreviewUrl, prepareVideo,
  VIDEO_ALLOWED_TYPES, VIDEO_MAX_COUNT, VIDEO_MAX_BYTES,
} from '../src/lib/attachVideo.js';

describe('attachVideo', () => {
  it('allows mp4/quicktime/webm only, case-insensitively', () => {
    expect(VIDEO_MAX_COUNT).toBe(1);
    expect(VIDEO_MAX_BYTES).toBe(30 * 1024 * 1024);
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

  it('rejects unsupported types and videos over 30MB', async () => {
    const pdf = new File([new Uint8Array([1])], 'doc.pdf', { type: 'application/pdf' });
    await expect(prepareVideo(pdf)).rejects.toThrow('unsupported_type');
    const big = new File([new Uint8Array([1])], 'big.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: VIDEO_MAX_BYTES + 1 });
    await expect(prepareVideo(big)).rejects.toThrow('too_large');
  });
});
