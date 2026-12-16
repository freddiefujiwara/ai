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
}));

import App from '../src/App.vue';
import { listRequests, result } from '../src/lib/api.js';

const THREAD = {
  id: 'c1', status: 'pending', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:00:00.000Z',
  title: '', preview: '詳細確認用の会話',
};

const OUT_MSG = { round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' };

let app;
let el;

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  // A previous test may have pushed a thread URL; reset it so the
  // app does not deep-link straight into that conversation on mount.
  window.history.pushState(null, '', '/');
  localStorage.clear();
  localStorage.setItem(
    'ai:session:v1',
    JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }),
  );
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD }] }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mountAndOpen(resultImpl) {
  result.mockImplementation(resultImpl);
  app = createApp(App);
  app.mount(el);
  await flush();
  // The default screen is the translate panel; go to the list via the 一覧 tab.
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelector('.request-row').click();
  await flush();
}

describe('thread view header refresh', () => {
  it('shows the refresh button in the header and re-fetches the open thread in the background', async () => {
    let calls = 0;
    let releaseSecond;
    await mountAndOpen(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          ok: true, id: 'c1', status: 'pending', round: 1, title: '',
          messages: [{ ...OUT_MSG }],
        });
      }
      return new Promise((resolve) => {
        releaseSecond = () => resolve({
          ok: true, id: 'c1', status: 'replied', round: 1, title: '',
          messages: [
            { ...OUT_MSG },
            { round: 1, direction: 'in', text: '手動更新で届いた返信です', at: '2026-11-25T01:05:00.000Z' },
          ],
        });
      });
    });
    expect(result).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('依頼です');

    // The header refresh button is present in the thread view too.
    const refresh = el.querySelector('.site-nav .session-note .nav-refresh');
    expect(refresh).not.toBeNull();
    expect(refresh.textContent).toContain('更新');
    expect(refresh.disabled).toBe(false);

    // Clicking re-fetches the open conversation right away. While
    // the fetch is in flight the button shows the busy label, and
    // the thread stays on screen (no blocking loading UI).
    refresh.click();
    await flush();
    expect(result).toHaveBeenCalledTimes(2);
    expect(refresh.disabled).toBe(true);
    expect(refresh.querySelector('.manual-refresh-icon').textContent).toBe('…');
    expect(refresh.getAttribute('aria-label')).toBe('更新中…');
    expect(el.querySelector('.manual-refresh [role="status"]').textContent).toBe('更新中…');
    refresh.click();
    expect(result).toHaveBeenCalledTimes(2);
    expect(el.querySelector('.thread-loading')).toBeNull();
    expect(el.textContent).toContain('依頼です');

    releaseSecond();
    await flush();
    expect(el.textContent).toContain('手動更新で届いた返信です');
    expect(refresh.disabled).toBe(false);
    expect(refresh.textContent).toContain('更新');
  });

  it('confirms a successful refresh even when the conversation is unchanged', async () => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: [{ ...OUT_MSG }],
    }));
    const refresh = el.querySelector('.site-nav .nav-refresh');
    const icon = refresh.querySelector('.manual-refresh-icon');
    const status = el.querySelector('.manual-refresh [role="status"]');
    refresh.click();
    await flush();
    expect(icon.textContent).toBe('✓');
    expect(status.textContent).toBe('更新しました');
    expect(el.querySelectorAll('.bubble.out')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1800);
    expect(icon.textContent).toBe('⟳');
    expect(status.textContent).toBe('');
  });

  it.each(['list', 'thread'])('shows an inline failure when the %s fetch fails and keeps the conversation', async (failed) => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: [{ ...OUT_MSG }],
    }));
    (failed === 'list' ? listRequests : result).mockRejectedValueOnce(new Error('network'));
    const refresh = el.querySelector('.site-nav .nav-refresh');
    refresh.click();
    await flush();
    expect(refresh.disabled).toBe(false);
    expect(refresh.querySelector('.manual-refresh-icon').textContent).toBe('!');
    expect(el.querySelector('.manual-refresh-error').textContent).toBe('更新できませんでした');
    expect(el.querySelector('.manual-refresh [role="status"]').textContent).toBe('更新できませんでした');
    expect(el.querySelector('.bubble.out').textContent).toContain('依頼です');
    await vi.advanceTimersByTimeAsync(4500);
    expect(el.querySelector('.manual-refresh-error')).toBeNull();
  });

  it('hides the refresh button for a brand-new (unsaved) conversation', async () => {
    result.mockImplementation(async () => ({ ok: true, id: 'c1', status: 'pending', round: 1, title: '', messages: [] }));
    app = createApp(App);
    app.mount(el);
    await flush();
    // Go to the list via the 一覧 tab (the default screen is the translate panel).
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    // A new conversation has no id yet, so there is nothing to refresh.
    await openNewRequest();
    await flush();
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい依頼');
    expect(el.querySelector('.site-nav .session-note .nav-refresh')).toBeNull();
  });
});

describe('reply attachments', () => {
  it('renders attachment thumbnails linked to their url under the message text', async () => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 2, title: '',
      messages: [
        { ...OUT_MSG },
        {
          round: 1, direction: 'in', text: '画像を添付しました', at: '2026-11-25T01:05:00.000Z',
          attachments: [
            { name: 'dummy-one.png', url: 'https://example.com/dummy-one.png' },
            { name: 'dummy-two.png', url: 'https://example.com/dummy-two.png' },
          ],
        },
        { round: 2, direction: 'in', text: '添付なしの返信です', at: '2026-11-25T01:10:00.000Z' },
      ],
    }));

    const bubbles = [...el.querySelectorAll('.bubble')];
    expect(bubbles).toHaveLength(3);

    // The message with attachments shows both thumbnails, each
    // wrapped in a link to the original url.
    const withImg = bubbles.find((b) => b.textContent.includes('画像を添付しました'));
    const imgs = withImg.querySelectorAll('.attachment-img');
    expect(imgs).toHaveLength(2);
    expect(imgs[0].getAttribute('src')).toBe('https://example.com/dummy-one.png');
    expect(imgs[0].getAttribute('alt')).toBe('dummy-one.png');
    const link = imgs[0].closest('a');
    expect(link.getAttribute('href')).toBe('https://example.com/dummy-one.png');
    expect(link.getAttribute('target')).toBe('_blank');

    // Messages without attachments render no image at all.
    const plain = bubbles.find((b) => b.textContent.includes('添付なしの返信です'));
    expect(plain.querySelectorAll('img')).toHaveLength(0);
    expect(bubbles[0].querySelectorAll('img')).toHaveLength(0);

    // A failed image load hides that attachment link only; the
    // message text and the other attachment stay in place.
    imgs[0].dispatchEvent(new Event('error'));
    await flush();
    expect(link.style.display).toBe('none');
    expect(imgs[1].closest('a').style.display).not.toBe('none');
    expect(withImg.textContent).toContain('画像を添付しました');
  });
});

// 新しい依頼は、依頼タブ (一覧) の「新しい依頼」ボタンから始める。
async function openNewRequest() {
  [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.trim() === '依頼').click();
  await flush();
  el.querySelector('.nav-menu')?.click();
  await flush();
  el.querySelector('.new-request').click();
}

describe('list drawer button (replaces the old back-to-list page)', () => {
  it('has no 「‹ 一覧」 button; ☰ opens the drawer and picking a request closes it', async () => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'pending', round: 1, title: '', messages: [{ ...OUT_MSG }],
    }));
    expect(el.querySelector('.thread-head .back-btn')).toBeNull();
    expect(el.querySelector('.nav-menu')).not.toBeNull();
    expect(el.querySelector('.drawer')).toBeNull();
    el.querySelector('.nav-menu').click();
    await flush();
    expect(el.querySelector('.drawer .request-row')).not.toBeNull();
    expect(el.querySelector('.drawer-backdrop')).not.toBeNull();
    el.querySelector('.drawer .request-row').click();
    await flush();
    expect(el.querySelector('.drawer')).toBeNull();
    expect(el.querySelector('.thread-head')).not.toBeNull();
    expect(window.location.pathname).not.toContain('/list');
  });

  it('shows the ☰ button on the new-request screen too', async () => {
    app = createApp(App);
    app.mount(el);
    await flush();
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    await openNewRequest();
    await flush();
    expect(el.querySelector('.nav-menu')).not.toBeNull();
  });
});

describe('conversation stays visible while it refreshes', () => {
  it('reopening a conversation shows the previous messages with no loading state, and a failed refresh keeps them', async () => {
    await mountAndOpen(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: [{ ...OUT_MSG }],
    }));
    expect(el.textContent).toContain('依頼です');
    el.querySelector('.nav-menu').click();
    await flush();

    // Slow refetch on reopen: cached messages are visible immediately.
    let release;
    result.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: [{ ...OUT_MSG }, { round: 1, direction: 'in', text: '新しい返信', at: '2026-11-25T01:09:00.000Z' }] });
    }));
    el.querySelector('.request-row').click();
    await flush();
    expect(el.querySelector('.thread-loading')).toBeNull();
    expect(el.textContent).toContain('依頼です');
    expect(el.querySelector('.composer textarea').disabled).toBe(false);
    release();
    await flush();
    expect(el.textContent).toContain('新しい返信');

    // A failed background refresh keeps the content and shows no error.
    result.mockImplementation(async () => { throw new Error('network'); });
    el.querySelector('.site-nav .nav-refresh').click();
    await flush();
    expect(el.textContent).toContain('新しい返信');
    expect(el.querySelector('.error')).toBeNull();
  });
});

describe('muse-like interactions', () => {
  it('groups the list by date and filters it with the search box', async () => {
    const today = new Date().toISOString();
    listRequests.mockImplementation(async () => ({ ok: true, requests: [
      { ...THREAD, id: 'a', preview: '今日の依頼です', last_activity_at: today, created_at: today },
      { ...THREAD, id: 'b', preview: '古い依頼です', last_activity_at: '2020-01-01T00:00:00.000Z', created_at: '2020-01-01T00:00:00.000Z' },
    ] }));
    result.mockImplementation(async () => ({ ok: true, id: 'a', status: 'replied', round: 1, title: '', messages: [] }));
    app = createApp(App);
    app.mount(el);
    await flush();
    [...el.querySelectorAll('.nav-tabs button')].find((b) => b.textContent.includes('依頼')).click();
    await flush();
    el.querySelector('.nav-menu')?.click();
    await flush();
    const labels = [...el.querySelectorAll('.list-group-label')].map((l) => l.textContent.replace(/^[▾▸]\s*/, ''));
    expect(labels).toEqual(['今日', 'それ以前']);
    const input = el.querySelector('.list-search');
    input.value = '古い';
    input.dispatchEvent(new Event('input'));
    await flush();
    expect(el.querySelectorAll('.request-item').length).toBe(1);
    expect(el.textContent).toContain('古い依頼です');
  });

  it('shows the waiting dots while a reply is pending', async () => {
    await mountAndOpen(async () => ({ ok: true, id: 'c1', status: 'pending', round: 1, title: '', messages: [{ ...OUT_MSG }] }));
    expect(el.querySelector('.pending-note .typing-dots')).not.toBeNull();
  });

  it('Ctrl+Enter sends from the composer, Enter alone does not on narrow screens', async () => {
    await mountAndOpen(async () => ({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: [{ ...OUT_MSG }] }));
    const ta = el.querySelector('.composer textarea');
    ta.value = 'こんにちは';
    ta.dispatchEvent(new Event('input'));
    const plain = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    ta.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    const ctrl = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
    ta.dispatchEvent(ctrl);
    expect(ctrl.defaultPrevented).toBe(true);
  });
});
