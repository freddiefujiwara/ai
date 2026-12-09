// 動画の送信前圧縮: 閾値・段階の落とし方 (WebCodecs -> ffmpeg.wasm -> 元のまま)・
// 元を必ず返すこと。実エンコードはブラウザが要るので、ここでは段階の
// 制御だけをスタブで確かめる。
import { describe, it, expect, vi } from 'vitest';
import {
  shouldCompressVideo, compressedName, compressVideo, compressWithWebCodecs, compressWithFfmpeg,
  VIDEO_COMPRESS_THRESHOLD_BYTES,
} from '../src/lib/compressVideo.js';

function fakeFile(size, name = 'rec.mov') {
  const f = new File([new Uint8Array([1])], name, { type: 'video/quicktime' });
  Object.defineProperty(f, 'size', { value: size });
  return f;
}
const MB = 1024 * 1024;

describe('compressVideo', () => {
  it('uses a 30MB threshold', () => {
    expect(VIDEO_COMPRESS_THRESHOLD_BYTES).toBe(30 * MB);
    expect(shouldCompressVideo(fakeFile(30 * MB - 1))).toBe(false);
    expect(shouldCompressVideo(fakeFile(30 * MB))).toBe(true);
    expect(shouldCompressVideo(null)).toBe(false);
  });

  it('renames the output to .mp4', () => {
    expect(compressedName('RPReplay_Final.MOV')).toBe('RPReplay_Final.mp4');
    expect(compressedName('a.b.mov')).toBe('a.b.mp4');
    expect(compressedName('')).toBe('video.mp4');
  });

  it('skips small videos without running any engine', async () => {
    const run = vi.fn();
    const f = fakeFile(5 * MB);
    const r = await compressVideo(f, { engines: [{ id: 'webcodecs', run }] });
    expect(run).not.toHaveBeenCalled();
    expect(r.file).toBe(f);
    expect(r.method).toBe('original');
  });

  it('uses the first engine when it shrinks the file', async () => {
    const f = fakeFile(80 * MB);
    const out = fakeFile(20 * MB, 'rec.mp4');
    const second = vi.fn();
    const stages = [];
    const r = await compressVideo(f, {
      onStage: (id) => stages.push(id),
      engines: [{ id: 'webcodecs', run: async () => out }, { id: 'ffmpeg', run: second }],
    });
    expect(r.file).toBe(out);
    expect(r.method).toBe('webcodecs');
    expect(second).not.toHaveBeenCalled();
    expect(stages).toEqual(['webcodecs']);
  });

  it('falls through webcodecs -> ffmpeg -> original and records reasons', async () => {
    const f = fakeFile(80 * MB);
    const ff = fakeFile(25 * MB, 'rec.mp4');
    const r1 = await compressVideo(f, {
      engines: [
        { id: 'webcodecs', run: async () => { throw new Error('webcodecs_unsupported'); } },
        { id: 'ffmpeg', run: async () => ff },
      ],
    });
    expect(r1.method).toBe('ffmpeg');
    expect(r1.file).toBe(ff);
    expect(r1.attempts[0]).toEqual({ id: 'webcodecs', ok: false, reason: 'webcodecs_unsupported' });

    const r2 = await compressVideo(f, {
      engines: [
        { id: 'webcodecs', run: async () => { throw new Error('boom'); } },
        { id: 'ffmpeg', run: async () => { throw new Error('ffmpeg_not_configured'); } },
      ],
    });
    expect(r2.method).toBe('original');
    expect(r2.file).toBe(f);
    expect(r2.attempts.map((a) => a.reason)).toEqual(['boom', 'ffmpeg_not_configured']);
  });

  it('never uses an output that is not clearly smaller', async () => {
    const f = fakeFile(40 * MB);
    const bigger = fakeFile(39 * MB, 'rec.mp4');
    const empty = fakeFile(0, 'rec.mp4');
    const r = await compressVideo(f, {
      engines: [{ id: 'webcodecs', run: async () => bigger }, { id: 'ffmpeg', run: async () => empty }],
    });
    expect(r.method).toBe('original');
    expect(r.file).toBe(f);
    expect(r.attempts.map((a) => a.reason)).toEqual(['not_smaller', 'not_smaller']);
  });

  it('reports unsupported WebCodecs and an unconfigured ffmpeg.wasm', async () => {
    // jsdom には VideoEncoder がない。
    await expect(compressWithWebCodecs(fakeFile(50 * MB))).rejects.toThrow('webcodecs_unsupported');
    // config.js の読み込み先は既定で空。
    await expect(compressWithFfmpeg(fakeFile(50 * MB))).rejects.toThrow('ffmpeg_not_configured');
  });
});
