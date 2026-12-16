// 添付画像のUI: ＋ボタン、プレビュー、送信時の attachments、
// 会話ごとの保持と Groq での非表示。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(),
  shareLogin: vi.fn(),
  issueShareLink: vi.fn(),
  ask: vi.fn(),
  answer: vi.fn(),
  result: vi.fn(),
  listRequests: vi.fn(),
  rename: vi.fn(),
  deleteRequest: vi.fn(), deleteAllRequests: vi.fn(),
  uploadImage: vi.fn(),
  uploadVideo: vi.fn(),
}));

// FileReader/canvas は jsdom と fake timers で不安定なので、前処理は
// スタブする (実体は attachImage.test.js が検証する)。
vi.mock('../src/lib/attachImage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    shrinkImage: vi.fn(async (file) => ({
      name: file.name, contentType: file.type, dataBase64: 'QUJD',
    })),
  };
});

vi.mock('../src/lib/attachVideo.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    prepareVideo: vi.fn(async (file) => ({
      name: file.name, contentType: file.type, dataBase64: 'QUJD',
    })),
  };
});

vi.mock('../src/lib/compressVideo.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, compressVideo: vi.fn(actual.compressVideo) };
});

import App from '../src/App.vue';
import { compressVideo } from '../src/lib/compressVideo.js';
import { ask, answer, result, listRequests, uploadImage, uploadVideo } from '../src/lib/api.js';

const mk = (id, preview, engine) => ({
  id, status: 'replied', round: 1, engine: engine || 'Muse',
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview,
});

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

const png = (name) => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });

function drop(files) {
  const form = el.querySelector('.composer');
  const evt = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(evt, 'dataTransfer', { value: { files } });
  form.dispatchEvent(evt);
}

async function dropAndSettle(files) {
  drop(files);
  // 画像の読み込みとアップロードの Promise を回す。
  for (let i = 0; i < 6; i += 1) await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.pushState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  localStorage.setItem('ai:seen:v1', '{}');
  window.URL.createObjectURL = vi.fn(() => 'blob:dummy-preview');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [mk('c1', '質問A', 'instinct')] }));
  result.mockImplementation(async (_t, id) => {
    // 送信直後の取り直しで、サーバーは送信メッセージの attachments を返す。
    const lastAsk = ask.mock.calls.length ? ask.mock.calls[ask.mock.calls.length - 1][3] : null;
    const atts = (lastAsk && lastAsk.attachments) || [];
    const sent = atts.length
      ? [{
        round: 1, direction: 'out', text: 'この画面を見て', at: '2026-11-25T01:00:00.000Z',
        attachments: atts.map((a) => {
          const isVid = String(a.fileId).includes('mp4');
          return {
            name: `${a.fileId}.png`,
            url: isVid ? `https://drive.google.com/file/d/${a.fileId}/view` : `https://lh3.googleusercontent.com/d/${a.fileId}`,
            fileId: a.fileId,
            ...(isVid ? { contentType: 'video/mp4' } : {}),
          };
        }),
      }]
      : [];
    return {
      ok: true, id, status: 'replied', round: 1, title: '', engine: 'instinct',
      messages: sent.length
        ? sent
        : [{ round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' }],
    };
  });
  uploadImage.mockImplementation(async (_t, image) => ({
    ok: true,
    attachment: {
      name: image.name,
      url: `https://lh3.googleusercontent.com/d/${image.name}`,
      fileId: `fid-${image.name}`,
      contentType: image.contentType,
    },
  }));
  uploadVideo.mockImplementation(async (_t, file) => ({
    ok: true,
    attachment: {
      name: file.name,
      url: `https://drive.google.com/file/d/fid-${file.name}/view`,
      fileId: `fid-${file.name}`,
      contentType: file.type,
    },
  }));
  ask.mockImplementation(async () => ({ ok: true, id: 'new-1', status: 'pending', round: 1, engine: 'Muse' }));
  answer.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'pending', round: 2 }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mount() {
  app = createApp(App);
  app.mount(el);
  await flush();
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
}

async function openNewRequest() {
  if (!el.querySelector('.new-request')) { el.querySelector('.nav-menu')?.click(); await flush(); }
  el.querySelector('.new-request').click();
  await flush();
}

async function openRow(i) {
  if (!el.querySelector('.request-row')) { el.querySelector('.nav-menu')?.click(); await flush(); }
  el.querySelectorAll('.request-row')[i].click();
  await flush();
}

describe('attachments UI', () => {
  it('shows the + attach button for Muse/Instinct and hides it for Groq', async () => {
    await mount();
    await openNewRequest();
    expect(el.querySelector('.attach-btn')).toBeTruthy();
    expect(el.querySelector('.attach-btn .attach-icon')).toBeTruthy();
    expect(el.querySelector('.attach-btn').textContent.trim()).toBe('');
    expect(el.querySelector('.attach-btn').getAttribute('aria-label')).toBe('画像や動画を添付');
    const groq = [...el.querySelectorAll('.engine-option')].find((b) => b.textContent.includes('Groq'));
    groq.click();
    await flush();
    expect(el.querySelector('.attach-btn')).toBeNull();
    const instinct = [...el.querySelectorAll('.engine-option')].find((b) => b.textContent.includes('Instinct'));
    instinct.click();
    await flush();
    expect(el.querySelector('.attach-btn')).toBeTruthy();
  });

  it('uploads dropped images, sends their fileIds and clears the preview', async () => {
    await mount();
    await openNewRequest();
    await dropAndSettle([png('a.png'), png('b.png')]);
    expect(uploadImage).toHaveBeenCalledTimes(2);
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(2);
    el.querySelector('.composer textarea').value = 'この画面を見て';
    el.querySelector('.composer textarea').dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 6; i += 1) await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][3].attachments).toEqual([{ fileId: 'fid-a.png' }, { fileId: 'fid-b.png' }]);
    for (let i = 0; i < 6; i += 1) await flush();
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
    // 送ったばかりの吹き出しに画像が出る。
    const imgs = el.querySelectorAll('.bubble.out .attachment-img');
    expect(imgs.length).toBe(2);
  });

  it('limits to four images and refuses others', async () => {
    await mount();
    await openNewRequest();
    await dropAndSettle([png('1.png'), png('2.png'), png('3.png'), png('4.png'), png('5.png')]);
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(4);
    expect(el.querySelector('.attach-error').textContent).toContain('4件');
    expect(el.querySelector('.attach-btn').disabled).toBe(true);
    expect(uploadImage).toHaveBeenCalledTimes(4);
  });

  it('× removes an image before sending', async () => {
    await mount();
    await openNewRequest();
    await dropAndSettle([png('a.png')]);
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(1);
    el.querySelector('.attach-remove').click();
    await flush();
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
  });

  it('keeps attachments per conversation like drafts', async () => {
    await mount();
    // 既存会話を開いて添付し、新しい依頼画面へ移って戻ると残っている。
    await openRow(0);
    await dropAndSettle([png('c.png')]);
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(1);
    await openNewRequest();
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(0);
    await openRow(0);
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(1);
  });

  it('answer carries attachments in an existing conversation', async () => {
    await mount();
    await openRow(0);
    await dropAndSettle([png('z.png')]);
    el.querySelector('.composer textarea').value = '続きです';
    el.querySelector('.composer textarea').dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 6; i += 1) await flush();
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer.mock.calls[0][3].attachments).toEqual([{ fileId: 'fid-z.png' }]);
  });

  it('attaches a video with a player preview and sends its fileId', async () => {
    await mount();
    await openNewRequest();
    const mp4 = (name) => new File([new Uint8Array([1, 2, 3])], name, { type: 'video/mp4' });
    await dropAndSettle([mp4('clip.mp4')]);
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(1);
    expect(el.querySelector('.attach-thumb video.attach-video')).toBeTruthy();
    const ta = el.querySelector('.composer textarea');
    ta.value = 'この動画を見て';
    ta.dispatchEvent(new Event('input'));
    el.querySelector('.composer').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await dropAndSettle([]);
    const opts = ask.mock.calls[ask.mock.calls.length - 1][3];
    expect(opts.attachments).toEqual([{ fileId: 'fid-clip.mp4' }]);
    const frame = el.querySelector('.bubble .attachment-video');
    expect(frame).toBeTruthy();
    expect(frame.getAttribute('src')).toBe('https://drive.google.com/file/d/fid-clip.mp4/preview');
  });

  it('uploads the compressed file for a large video, and the original when compression fails', async () => {
    await mount();
    await openNewRequest();
    const big = (name) => {
      const f = new File([new Uint8Array([1, 2, 3])], name, { type: 'video/quicktime' });
      Object.defineProperty(f, 'size', { value: 60 * 1024 * 1024 });
      return f;
    };
    const small = new File([new Uint8Array([1])], 'small.mp4', { type: 'video/mp4' });
    const orig = big('rec.mov');
    // 圧縮が成功した場合は圧縮後のファイルが送られる。
    compressVideo.mockImplementationOnce(async () => ({ file: small, method: 'webcodecs', attempts: [] }));
    await dropAndSettle([orig]);
    expect(uploadVideo.mock.calls[uploadVideo.mock.calls.length - 1][1]).toBe(small);
    expect(el.querySelectorAll('.attach-thumb.failed')).toHaveLength(0);
  });

  it('keeps going with the original when every compression level fails', async () => {
    await mount();
    await openNewRequest();
    const f = new File([new Uint8Array([1, 2, 3])], 'rec.mov', { type: 'video/quicktime' });
    Object.defineProperty(f, 'size', { value: 60 * 1024 * 1024 });
    // 実装のまま (jsdom には WebCodecs がなく ffmpeg.wasm も未設定) -> 元のまま送る。
    await dropAndSettle([f]);
    expect(uploadVideo.mock.calls[uploadVideo.mock.calls.length - 1][1]).toBe(f);
    expect(el.querySelectorAll('.attach-thumb.failed')).toHaveLength(0);
  });

  it('refuses a second video, over-100MB videos and other types', async () => {
    await mount();
    await openNewRequest();
    const mp4 = (name) => new File([new Uint8Array([1, 2, 3])], name, { type: 'video/mp4' });
    await dropAndSettle([mp4('a.mp4'), mp4('b.mp4')]);
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(1);
    expect(el.querySelector('.attach-error').textContent).toContain('動画は1本まで');
    const big = new File([new Uint8Array([1])], 'big.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: 101 * 1024 * 1024 });
    await dropAndSettle([big]);
    expect(el.querySelector('.attach-error').textContent).toContain('100MB');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(1);
    const avi = new File([new Uint8Array([1])], 'x.avi', { type: 'video/avi' });
    await dropAndSettle([avi]);
    expect(el.querySelector('.attach-error').textContent).toContain('MP4 / MOV / WebM');
    expect(el.querySelectorAll('.attach-thumb')).toHaveLength(1);
  });
});
