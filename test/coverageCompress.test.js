// compressWithWebCodecs / compressWithFfmpeg の制御をモックで確かめる。
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  track: { displayWidth: 3840, displayHeight: 2160 },
  conversion: null,
  buffer: new Uint8Array([1, 2, 3]).buffer,
  checkTrack: { displayWidth: 1920, displayHeight: 1080 },
  ffCode: 0,
  ffData: new Uint8Array([9, 9]),
  ffTerminateThrows: false,
}));

vi.mock('mediabunny', () => ({
  MP4: 'mp4', QTFF: 'qtff', WEBM: 'webm',
  BlobSource: class { constructor(file) { this.file = file; } },
  BufferSource: class { constructor(buffer) { this.buffer = buffer; } },
  BufferTarget: class { constructor() { this.buffer = state.buffer; } },
  Mp4OutputFormat: class {},
  Input: class {
    constructor(opts) { this.opts = opts; }
    async getPrimaryVideoTrack() {
      return this.opts.source instanceof Object && 'buffer' in this.opts.source ? state.checkTrack : state.track;
    }
  },
  Output: class { constructor(opts) { this.format = opts.format; this.target = opts.target; } },
  Conversion: {
    init: async () => state.conversion,
  },
}));

vi.mock('@ffmpeg/ffmpeg', () => ({
  FFmpeg: class {
    on(event, cb) { this.cb = cb; }
    async load() { if (this.cb) this.cb({ progress: 1.5 }); }
    async writeFile() {}
    async exec() { return state.ffCode; }
    async readFile() { return state.ffData; }
    terminate() { if (state.ffTerminateThrows) throw new Error('already'); }
  },
}));

vi.mock('../src/config.js', () => ({
  API_URL: '',
  GOOGLE_CLIENT_ID: 'dummy',
  FFMPEG_CORE_URL: 'https://example.com/ffmpeg-core.js',
  FFMPEG_WASM_URL: 'https://example.com/ffmpeg-core.wasm',
}));

import { compressWithWebCodecs, compressWithFfmpeg } from '../src/lib/compressVideo.js';

function fakeFile(name = 'rec.mov') {
  const f = new File([new Uint8Array([1])], name, { type: 'video/quicktime' });
  if (!f.arrayBuffer) f.arrayBuffer = async () => new Uint8Array([1]).buffer;
  return f;
}

beforeEach(() => {
  state.track = { displayWidth: 3840, displayHeight: 2160 };
  state.buffer = new Uint8Array([1, 2, 3]).buffer;
  state.checkTrack = { displayWidth: 1920, displayHeight: 1080 };
  state.ffCode = 0;
  state.ffData = new Uint8Array([9, 9]);
  state.ffTerminateThrows = false;
  state.conversion = {
    isValid: true,
    discardedTracks: [{ track: { type: 'audio' } }, {}],
    onProgress: null,
    async execute() { if (this.onProgress) this.onProgress(2); },
  };
  globalThis.VideoEncoder = function () {};
  globalThis.VideoDecoder = function () {};
});

describe('compressWithWebCodecs (mocked mediabunny)', () => {
  it('transcodes a large video and reports clamped progress', async () => {
    const progress = [];
    const out = await compressWithWebCodecs(fakeFile(), { onProgress: (p) => progress.push(p) });
    expect(out.name).toBe('rec.mp4');
    expect(out.type).toBe('video/mp4');
    expect(progress).toEqual([1]);
  });
  it('keeps size when already small enough', async () => {
    state.track = { displayWidth: 1280, displayHeight: 720 };
    const out = await compressWithWebCodecs(fakeFile());
    expect(out.name).toBe('rec.mp4');
  });
  it('throws for unsupported / no track / invalid / discarded / empty / no output video', async () => {
    delete globalThis.VideoEncoder;
    await expect(compressWithWebCodecs(fakeFile())).rejects.toThrow('webcodecs_unsupported');
    globalThis.VideoEncoder = function () {};
    delete globalThis.VideoDecoder;
    await expect(compressWithWebCodecs(fakeFile())).rejects.toThrow('webcodecs_unsupported');
    globalThis.VideoDecoder = function () {};
    state.track = null;
    await expect(compressWithWebCodecs(fakeFile())).rejects.toThrow('no_video_track');
    state.track = { displayWidth: 640, displayHeight: 480 };
    state.conversion = { isValid: false, discardedTracks: [], async execute() {} };
    await expect(compressWithWebCodecs(fakeFile())).rejects.toThrow('conversion_invalid');
    state.conversion = { isValid: true, discardedTracks: [{ track: { type: 'video' } }], async execute() {} };
    await expect(compressWithWebCodecs(fakeFile())).rejects.toThrow('video_track_discarded');
    state.conversion = { isValid: true, discardedTracks: [], async execute() {} };
    state.buffer = new ArrayBuffer(0);
    await expect(compressWithWebCodecs(fakeFile())).rejects.toThrow('empty_output');
    state.buffer = null;
    await expect(compressWithWebCodecs(fakeFile())).rejects.toThrow('empty_output');
    state.buffer = new Uint8Array([1]).buffer;
    state.checkTrack = null;
    await expect(compressWithWebCodecs(fakeFile())).rejects.toThrow('output_has_no_video');
  });
});

describe('compressWithFfmpeg (mocked)', () => {
  it('transcodes and reports clamped progress', async () => {
    const progress = [];
    const out = await compressWithFfmpeg(fakeFile(), { onProgress: (p) => progress.push(p) });
    expect(out.name).toBe('rec.mp4');
    expect(progress).toEqual([1]);
  });
  it('throws on ffmpeg failure / empty output, terminate errors are ignored', async () => {
    state.ffCode = 1;
    state.ffTerminateThrows = true;
    await expect(compressWithFfmpeg(fakeFile())).rejects.toThrow('ffmpeg_failed');
    state.ffCode = 0;
    state.ffData = new Uint8Array(0);
    await expect(compressWithFfmpeg(fakeFile())).rejects.toThrow('empty_output');
    state.ffData = null;
    await expect(compressWithFfmpeg(fakeFile())).rejects.toThrow('empty_output');
  });
});
