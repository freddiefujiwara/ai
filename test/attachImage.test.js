// 添付画像の前処理 (許可タイプ・サイズ・縮小の判定) のテスト。
// canvas の実圧縮は jsdom では動かないので、小さい画像のそのまま
// 返す経路と判定ロジックを確かめる。全てダミーデータ。
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  isAttachableImage, dataUrlToBase64, fitWithin, shrinkImage,
  ATTACH_ALLOWED_TYPES, ATTACH_MAX_COUNT, ATTACH_MAX_BYTES,
} from '../src/lib/attachImage.js';

describe('attachImage', () => {
  it('allows png/jpeg/webp/gif only, case-insensitively', () => {
    expect(ATTACH_MAX_COUNT).toBe(4);
    expect(ATTACH_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(ATTACH_ALLOWED_TYPES).toContain('image/png');
    expect(isAttachableImage({ type: 'image/png' })).toBe(true);
    expect(isAttachableImage({ type: 'IMAGE/JPEG' })).toBe(true);
    expect(isAttachableImage({ type: 'image/gif' })).toBe(true);
    expect(isAttachableImage({ type: 'image/svg+xml' })).toBe(false);
    expect(isAttachableImage({ type: 'video/mp4' })).toBe(false);
    expect(isAttachableImage({ type: '' })).toBe(false);
    expect(isAttachableImage(null)).toBe(false);
  });

  it('extracts the base64 part of a data URL', () => {
    expect(dataUrlToBase64('data:image/png;base64,QUJD')).toBe('QUJD');
    expect(dataUrlToBase64('no-comma')).toBe('');
  });

  it('fitWithin keeps small sizes and scales down to the long edge', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(5120, 2880)).toEqual({ width: 2560, height: 1440 });
    expect(fitWithin(1000, 8000)).toEqual({ width: 320, height: 2560 });
    expect(fitWithin(0, 100)).toEqual({ width: 0, height: 0 });
  });

  it('returns a small image as-is with its base64 body', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const file = new File([bytes], 'shot.png', { type: 'image/png' });
    const out = await shrinkImage(file);
    expect(out.contentType).toBe('image/png');
    expect(out.name).toBe('shot.png');
    expect(out.dataBase64).toBe(Buffer.from(bytes).toString('base64'));
  });

  it('keeps a gif as-is up to 10MB and rejects a larger gif', async () => {
    const ok = new File([new Uint8Array(1024)], 'anim.gif', { type: 'image/gif' });
    expect((await shrinkImage(ok)).contentType).toBe('image/gif');
    const big = new File([new Uint8Array(ATTACH_MAX_BYTES + 1)], 'big.gif', { type: 'image/gif' });
    await expect(shrinkImage(big)).rejects.toThrow('too_large');
  });

  it('rejects unsupported types before reading', async () => {
    const file = new File([new Uint8Array(8)], 'clip.mp4', { type: 'video/mp4' });
    await expect(shrinkImage(file)).rejects.toThrow('unsupported_type');
  });
});

describe('shrinkImage rejection and fallback paths', () => {
  function stubImage(mode) {
    vi.stubGlobal('Image', class {
      set src(_v) {
        setTimeout(() => {
          if (mode === 'error') this.onerror && this.onerror(new Error('x'));
          else { this.naturalWidth = 0; this.naturalHeight = 0; this.onload && this.onload(); }
        }, 0);
      }
    });
  }
  afterEach(() => vi.unstubAllGlobals());
  it('rejects unsupported types', async () => {
    await expect(shrinkImage(new File(['x'], 'a.svg', { type: 'image/svg+xml' }))).rejects.toThrow('unsupported_type');
  });
  it('rejects a GIF over the size cap', async () => {
    const f = new File(['x'], 'a.gif', { type: 'image/gif' });
    Object.defineProperty(f, 'size', { value: ATTACH_MAX_BYTES + 1 });
    await expect(shrinkImage(f)).rejects.toThrow('too_large');
  });
  it('returns a big GIF under the cap untouched', async () => {
    const f = new File(['GIF'], 'a.gif', { type: 'image/gif' });
    Object.defineProperty(f, 'size', { value: 5 * 1024 * 1024 });
    const out = await shrinkImage(f);
    expect(out.contentType).toBe('image/gif');
  });
  it('falls back to the original when canvas shrinking fails (jsdom cannot decode)', async () => {
    stubImage('error');
    const f = new File(['PNGDATA'], 'big.png', { type: 'image/png' });
    Object.defineProperty(f, 'size', { value: 3 * 1024 * 1024 });
    const out = await shrinkImage(f);
    expect(out.contentType).toBe('image/png');
  });
  it('rejects an oversize non-GIF when it cannot be shrunk', async () => {
    stubImage('zero');
    const f = new File(['PNGDATA'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(f, 'size', { value: ATTACH_MAX_BYTES + 1 });
    await expect(shrinkImage(f)).rejects.toThrow('too_large');
  });
});
