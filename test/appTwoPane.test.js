import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  exchangeSession: vi.fn(), shareLogin: vi.fn(), issueShareLink: vi.fn(),
  ask: vi.fn(), answer: vi.fn(), result: vi.fn(), listRequests: vi.fn(),
  rename: vi.fn(), deleteRequest: vi.fn(), deleteAllRequests: vi.fn(),
}));

import { listRequests, result } from '../src/lib/api.js';

const THREAD = {
  id: 'c1', status: 'replied', round: 1,
  created_at: '2026-11-25T01:00:00.000Z', last_activity_at: '2026-11-25T01:05:00.000Z',
  title: '', preview: '二ペイン確認用の会話',
};

let app;
let el;
const flush = async () => { await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(0); };

async function mountWide(path) {
  window.matchMedia = (q) => ({
    matches: q.includes('900px'), media: q,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  window.history.pushState(null, '', path);
  const { default: App } = await import('../src/App.vue');
  app = createApp(App);
  app.mount(el);
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem('ai:session:v1', JSON.stringify({ token: 'dummy', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' }));
  localStorage.setItem('ai:seen:v1', '{}');
  document.body.innerHTML = '';
  el = document.createElement('div');
  document.body.appendChild(el);
  listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD }] }));
  result.mockImplementation(async () => ({
    ok: true, id: 'c1', status: 'replied', round: 1, title: '',
    messages: [{ round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' }],
  }));
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  delete window.matchMedia;
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('desktop two-pane layout', () => {
  it('shows the sidebar next to the new-request screen', async () => {
    await mountWide('/ai/new');
    expect(el.querySelector('.requests-layout.two-pane .req-sidebar .request-row')).not.toBeNull();
    expect(el.querySelector('.req-pane .composer')).not.toBeNull();
    // refresh and unread live in the sidebar, not the header
    expect(el.querySelector('.site-nav .nav-refresh')).toBeNull();
    expect(el.querySelector('.req-sidebar .side-refresh')).not.toBeNull();
  });

  it('keeps the sidebar while a conversation is open, highlights it, and has no back button or drawer button', async () => {
    await mountWide('/ai/c1/instinct');
    expect(el.querySelector('.req-sidebar .request-item.current')).not.toBeNull();
    expect(el.querySelector('.req-pane .thread-head')).not.toBeNull();
    expect(el.querySelector('.thread-head .back-btn')).toBeNull();
    expect(el.querySelector('.nav-menu')).toBeNull();
    expect(el.textContent).toContain('依頼です');
  });

  it('opens a conversation from the sidebar without leaving the two-pane layout', async () => {
    await mountWide('/ai/new');
    el.querySelector('.req-sidebar .request-row').click();
    await flush();
    expect(el.querySelector('.req-sidebar .request-row')).not.toBeNull();
    expect(el.querySelector('.req-pane .composer')).not.toBeNull();
  });

  it('puts delete inside each row\'s ⋯ menu', async () => {
    await mountWide('/ai/new');
    const item = el.querySelector('.req-sidebar .request-item');
    expect(item.querySelector(':scope > .danger-btn')).toBeNull();
    expect(item.querySelector('details.row-menu summary')).not.toBeNull();
    expect(item.querySelector('details.row-menu .danger-btn').textContent).toBe('削除');
  });
  it('keeps refreshing the sidebar list while a conversation is open', async () => {
    await mountWide('/ai/c1/instinct');
    const before = listRequests.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    await flush();
    expect(listRequests.mock.calls.length).toBeGreaterThan(before);
  });
});


describe('sidebar manual refresh feedback', () => {
  it('shows … while refreshing, ignores extra clicks, then ✓ on success and resets', async () => {
    await mountWide('/ai/c1/instinct');
    let release;
    result.mockImplementationOnce(() => new Promise((r) => { release = () => r({ ok: true, id: 'c1', status: 'replied', round: 1, title: '', messages: [{ round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' }] }); }));
    const refresh = el.querySelector('.req-sidebar .side-refresh');
    const icon = () => refresh.querySelector('.manual-refresh-icon').textContent;
    const status = () => el.querySelector('.req-sidebar .manual-refresh [role="status"]').textContent;
    expect(icon()).toBe('⟳');
    const before = result.mock.calls.length;
    refresh.click();
    await flush();
    expect(refresh.disabled).toBe(true);
    expect(icon()).toBe('…');
    expect(refresh.getAttribute('aria-label')).toBe('更新中…');
    expect(status()).toBe('更新中…');
    refresh.click();
    expect(result.mock.calls.length).toBe(before + 1);
    release();
    await flush();
    expect(refresh.disabled).toBe(false);
    expect(icon()).toBe('✓');
    expect(status()).toBe('更新しました');
    await vi.advanceTimersByTimeAsync(1800);
    expect(icon()).toBe('⟳');
    expect(status()).toBe('');
  });

  it.each(['list', 'thread'])('shows ! and a short error when the %s fetch fails, then resets', async (failed) => {
    await mountWide('/ai/c1/instinct');
    (failed === 'list' ? listRequests : result).mockRejectedValueOnce(new Error('network'));
    const refresh = el.querySelector('.req-sidebar .side-refresh');
    refresh.click();
    await flush();
    expect(refresh.disabled).toBe(false);
    expect(refresh.querySelector('.manual-refresh-icon').textContent).toBe('!');
    expect(el.querySelector('.req-sidebar .manual-refresh-error').textContent).toBe('更新できませんでした');
    expect(el.querySelector('.req-sidebar .manual-refresh [role="status"]').textContent).toBe('更新できませんでした');
    expect(el.textContent).toContain('依頼です');
    await vi.advanceTimersByTimeAsync(4500);
    expect(el.querySelector('.req-sidebar .manual-refresh-error')).toBeNull();
    expect(refresh.querySelector('.manual-refresh-icon').textContent).toBe('⟳');
  });

  it('confirms success on the list-only refresh (new-request screen, no open conversation)', async () => {
    await mountWide('/ai/new');
    const refresh = el.querySelector('.req-sidebar .side-refresh');
    refresh.click();
    await flush();
    expect(refresh.querySelector('.manual-refresh-icon').textContent).toBe('✓');
    await vi.advanceTimersByTimeAsync(1800);
    expect(refresh.querySelector('.manual-refresh-icon').textContent).toBe('⟳');
  });
});

describe('new-request layout', () => {
  it('groups cards and composer in the centered new-request layout, not for an existing conversation', async () => {
    await mountWide('/ai/new');
    expect(el.querySelector('.thread-screen.new-request-screen .engine-toggle')).not.toBeNull();
    expect(el.querySelector('.thread-screen.new-request-screen > .composer')).not.toBeNull();
  });
  it('keeps an existing conversation unchanged (no new-request class)', async () => {
    await mountWide('/ai/c1/instinct');
    expect(el.querySelector('.thread-screen')).not.toBeNull();
    expect(el.querySelector('.thread-screen.new-request-screen')).toBeNull();
  });
});

describe('desktop composer keys', () => {
  const mk = (init) => new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });

  it('by default Enter sends; Shift+Enter and IME-composing Enter do not', async () => {
    localStorage.removeItem('ai:enter-send:v1');
    await mountWide('/ai/c1/instinct');
    const ta = el.querySelector('.composer textarea');
    const toggle = el.querySelector('.composer .enter-toggle input');
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(true);
    const shift = mk({ shiftKey: true });
    ta.dispatchEvent(shift);
    expect(shift.defaultPrevented).toBe(false);
    const ime = mk({ isComposing: true });
    ta.dispatchEvent(ime);
    expect(ime.defaultPrevented).toBe(false);
    const ime229 = mk({ keyCode: 229 });
    ta.dispatchEvent(ime229);
    expect(ime229.defaultPrevented).toBe(false);
    const plain = mk({});
    ta.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
  });

  it('with "Enterで送信" off: Enter is a newline, Ctrl/Cmd+Enter sends, IME never sends; the choice is remembered', async () => {
    localStorage.removeItem('ai:enter-send:v1');
    await mountWide('/ai/c1/instinct');
    const toggle = el.querySelector('.composer .enter-toggle input');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(localStorage.getItem('ai:enter-send:v1')).toBe('off');
    const ta = el.querySelector('.composer textarea');
    const plain = mk({});
    ta.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    const ime = mk({ isComposing: true, ctrlKey: false });
    ta.dispatchEvent(ime);
    expect(ime.defaultPrevented).toBe(false);
    const ctrl = mk({ ctrlKey: true });
    ta.dispatchEvent(ctrl);
    expect(ctrl.defaultPrevented).toBe(true);
    const meta = mk({ metaKey: true });
    ta.dispatchEvent(meta);
    expect(meta.defaultPrevented).toBe(true);
    expect(el.querySelector('.composer button[type=submit]')).not.toBeNull();
    localStorage.removeItem('ai:enter-send:v1');
  });

  it('restores the saved "off" choice on the next load', async () => {
    localStorage.setItem('ai:enter-send:v1', 'off');
    await mountWide('/ai/c1/instinct');
    expect(el.querySelector('.composer .enter-toggle input').checked).toBe(false);
    localStorage.removeItem('ai:enter-send:v1');
  });
});

describe('collapsible sidebar', () => {
  it('collapses to an icon rail, keeps open/close in localStorage, and expands again', async () => {
    await mountWide('/ai/c1/instinct');
    expect(el.querySelector('.req-sidebar .side-toggle')).not.toBeNull();
    el.querySelector('.req-sidebar .side-toggle').click();
    await flush();
    expect(el.querySelector('.req-sidebar.collapsed .side-rail')).not.toBeNull();
    expect(el.querySelector('.req-sidebar .request-row')).toBeNull();
    expect(el.querySelectorAll('.side-rail .rail-item').length).toBe(1);
    expect(el.querySelector('.rail-item.current')).not.toBeNull();
    expect(localStorage.getItem('ai:sidebar:v1')).toBe('collapsed');
    // the conversation pane stays
    expect(el.textContent).toContain('依頼です');
    // rail "＋" opens a new request, rail item reopens a conversation
    el.querySelector('.rail-new').click();
    await flush();
    expect(el.querySelector('.thread-title')?.textContent).toContain('新しい依頼');
    el.querySelector('.rail-item').click();
    await flush();
    expect(el.textContent).toContain('依頼です');
    el.querySelector('.side-rail .rail-btn[aria-label="一覧を開く"]').click();
    await flush();
    expect(el.querySelector('.req-sidebar .request-row')).not.toBeNull();
    expect(localStorage.getItem('ai:sidebar:v1')).toBe('open');
  });
});

describe('draft length limit', () => {
  const setDraft = async (ta, text) => { ta.value = text; ta.dispatchEvent(new Event('input')); await flush(); };

  it('shows n / limit and disables send over the limit (instinct 20000)', async () => {
    result.mockImplementation(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'instinct',
      messages: [{ round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' }],
    }));
    listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD, engine: 'instinct' }] }));
    await mountWide('/ai/c1/instinct');
    const ta = el.querySelector('.composer textarea');
    const btn = el.querySelector('.composer button[type=submit]');
    await setDraft(ta, 'あ'.repeat(5000));
    expect(el.querySelector('.draft-count').textContent).toContain('5,000 / 20,000');
    expect(btn.disabled).toBe(false);
    await setDraft(ta, 'あ'.repeat(20000));
    expect(btn.disabled).toBe(false);
    await setDraft(ta, 'あ'.repeat(20001));
    expect(btn.disabled).toBe(true);
    expect(el.querySelector('.draft-count').classList.contains('over')).toBe(true);
    expect(el.querySelector('.draft-count').textContent).toContain('分けて送ってください');
  });

  it('keeps 4000 for Muse conversations', async () => {
    result.mockImplementation(async () => ({
      ok: true, id: 'c1', status: 'replied', round: 1, title: '', engine: 'muse',
      messages: [{ round: 1, direction: 'out', text: '依頼です', at: '2026-11-25T01:00:00.000Z' }],
    }));
    listRequests.mockImplementation(async () => ({ ok: true, requests: [{ ...THREAD, engine: 'muse' }] }));
    await mountWide('/ai/c1');
    const ta = el.querySelector('.composer textarea');
    await setDraft(ta, 'あ'.repeat(4001));
    expect(el.querySelector('.draft-count').textContent).toContain('/ 4,000');
    expect(el.querySelector('.composer button[type=submit]').disabled).toBe(true);
  });
});

describe('send shortcut hint', () => {
  it('shows Shift+Enter when Enter sends, Ctrl/Cmd+Enter when it is off, on PC width only', async () => {
    await mountWide('/ai/new');
    await flush();
    expect(el.querySelector('.composer .enter-hint').textContent).toBe('Shift+Enterで改行');
    const toggle = el.querySelector('.composer .enter-toggle input');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    await flush();
    expect(el.querySelector('.composer .enter-hint').textContent).toBe('Ctrl/⌘+Enterで送信');
  });
});
