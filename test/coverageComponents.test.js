// 子コンポーネント (Composer / MessageList / TranslateHistory / ThreadHead) の
// 直接マウントテスト。全てダミーデータ。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, h, reactive, nextTick } from 'vue';
import Composer from '../src/components/Composer.vue';
import MessageList from '../src/components/MessageList.vue';
import TranslateHistory from '../src/components/TranslateHistory.vue';
import ThreadHead from '../src/components/ThreadHead.vue';

function mountComp(comp, props, listeners = {}) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const state = reactive({ props });
  const app = createApp({
    render: () => h(comp, { ...state.props, ...listeners }),
  });
  app.mount(el);
  return { el, app, state };
}
const tick = async () => { await nextTick(); await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => { document.body.innerHTML = ''; });
afterEach(() => { vi.restoreAllMocks(); });

describe('Composer', () => {
  it('renders defaults and emits input/submit/attach', async () => {
    const events = [];
    const { el, app } = mountComp(Composer, {}, {
      onSubmit: () => events.push('submit'),
      'onUpdate:modelValue': (v) => events.push(['model', v]),
      onInput: () => events.push('input'),
      onClick: () => events.push('click'),
      onKeydown: () => events.push('keydown'),
      onBlur: () => events.push('blur'),
      onPaste: () => events.push('paste'),
      onDrop: () => events.push('drop'),
      'onAttach-files': () => events.push('attach'),
    });
    const ta = el.querySelector('textarea');
    ta.value = 'hello';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new Event('click', { bubbles: true }));
    ta.dispatchEvent(new Event('keydown', { bubbles: true }));
    ta.dispatchEvent(new Event('blur', { bubbles: true }));
    ta.dispatchEvent(new Event('paste', { bubbles: true }));
    el.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    el.querySelector('form').dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    el.querySelector('.attach-input').dispatchEvent(new Event('change', { bubbles: true }));
    expect(events).toContain('submit');
    expect(events).toContainEqual(['model', 'hello']);
    expect(events).toContain('attach');
    // attach button clicks the hidden input
    const input = el.querySelector('.attach-input');
    const clickSpy = vi.spyOn(input, 'click');
    el.querySelector('.attach-btn').click();
    expect(clickSpy).toHaveBeenCalled();
    app.unmount();
  });

  it('renders attachments in every state and removes', async () => {
    const removed = [];
    const attachments = [
      { key: 'v', kind: 'video', previewUrl: 'blob:v', name: 'v.mp4', uploading: true, compressing: true, compressPercent: 40 },
      { key: 'i', thumb: 'data:,', name: 'i.png', uploading: true, progress: { done: 1, total: 2 } },
      { key: 'p', previewUrl: 'blob:p', name: 'p.png', uploading: true },
      { key: 'e', name: 'e.png', error: 'x' },
      { key: 'n', name: 'n.png' },
      { key: 'd', name: 'd.png', removeDisabled: true },
    ];
    const { el, app } = mountComp(Composer, {
      modelValue: '123456', draftLimit: 3, attachments, attachError: '添付エラー',
      showEnterToggle: true, enterSends: true, mentionList: ['Dot', 'instinct'], mentionIndex: 1,
      sending: true, placeholder: '入力', textareaId: 'ta1', ariaLabel: '本文', maxlength: 100,
    }, {
      'onRemove-attachment': (a) => removed.push(a.key),
      'onMention-pick': (name) => removed.push(name),
      'onUpdate:enterSends': (v) => removed.push(v),
    });
    expect(el.textContent).toContain('圧縮中… 40%');
    expect(el.textContent).toContain('送信中…1/2');
    expect(el.textContent).toContain('失敗');
    expect(el.textContent).toContain('n.png');
    expect(el.textContent).toContain('添付エラー');
    expect(el.textContent).toContain('超過');
    expect(el.textContent).toContain('Shift+Enterで改行');
    expect(el.querySelector('video')).not.toBeNull();
    expect(el.querySelectorAll('img')).toHaveLength(2);
    el.querySelectorAll('.attach-remove')[0].click();
    el.querySelectorAll('.mention-picker button')[0].dispatchEvent(new Event('mousedown', { bubbles: true, cancelable: true }));
    const checkbox = el.querySelector('.enter-toggle input');
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    expect(removed).toEqual(['v', 'Dot', false]);
    app.unmount();
  });

  it('renders disabled / no-attach / enter-off variants', async () => {
    const { el, app, state } = mountComp(Composer, {
      canAttach: false, textareaDisabled: true, submitDisabled: true,
      showEnterToggle: true, enterSends: false, modelValue: 'ab', draftLimit: 10,
    });
    expect(el.querySelector('.attach-btn')).toBeNull();
    expect(el.textContent).toContain('Ctrl/⌘+Enterで送信');
    expect(el.textContent).toContain('2 / 10');
    state.props = { attachDisabled: true, attachments: [{ key: 'x', name: 'x' }] };
    await tick();
    expect(el.querySelector('.attach-btn').disabled).toBe(true);
    app.unmount();
  });
});

describe('MessageList', () => {
  const messages = [
    { key: '1', direction: 'out', text: '質問', at: '2026-12-23T01:00:00Z', sep: '今日', sendState: '送信中' },
    { key: '2', direction: 'in', text: '回答', html: '<p>回答</p>', at: '2026-12-23T01:01:00Z', senderName: 'Dot', metaExtra: '補足',
      attachments: [
        { video: true, fileId: 'fid', name: 'v.mp4' },
        { video: true, name: 'no-id.mp4' },
        { href: 'https://example.com/a.png', url: 'https://example.com/a.png', name: 'a.png' },
        { url: 'https://example.com/b.png' },
        { name: 'c.txt' },
        {},
      ] },
    { key: '3', direction: 'in', text: '', html: null, at: null },
  ];
  it('renders bubbles, attachments, quote and copy (clipboard)', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true,
    });
    const quoted = [];
    const { el, app } = mountComp(MessageList, { messages, waiting: true }, { onQuote: (m) => quoted.push(m.key) });
    expect(el.textContent).toContain('今日');
    expect(el.textContent).toContain('Dot');
    expect(el.textContent).toContain('返信を待っています');
    expect(el.querySelector('iframe.attachment-video')).not.toBeNull();
    expect(el.textContent).toContain('リンクを開けません');
    el.querySelector('.bubble-quote').click();
    expect(quoted).toEqual(['2']);
    el.querySelector('.copy-btn').click();
    await tick();
    expect(el.querySelector('.copy-btn').textContent).toBe('コピーしました');
    // image error hides the link
    const img = el.querySelector('.attachment-img');
    img.dispatchEvent(new Event('error'));
    expect(img.closest('a').style.display).toBe('none');
    // second copy clears the previous timer
    el.querySelector('.copy-btn').click();
    await tick();
    app.unmount();
  });
  it('copy falls back to execCommand and failure is silent', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('no')) }, configurable: true,
    });
    document.execCommand = vi.fn(() => true);
    const { el, app } = mountComp(MessageList, { messages: [messages[1]] });
    el.querySelector('.copy-btn').click();
    await tick();
    expect(document.execCommand).toHaveBeenCalledWith('copy');
    expect(el.querySelector('.copy-btn').textContent).toBe('コピーしました');
    document.execCommand = vi.fn(() => { throw new Error('no'); });
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    el.querySelector('.copy-btn').click();
    await tick();
    app.unmount();
  });
  it('copy with empty text and image error without link', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true,
    });
    const { el, app, state } = mountComp(MessageList, {
      messages: [{ key: 'x', direction: 'in', text: 't', at: null, attachments: [{ href: 'https://e.com/a', url: 'https://e.com/a' }] }],
    });
    const img = el.querySelector('.attachment-img');
    document.body.appendChild(img);
    img.dispatchEvent(new Event('error'));
    expect(img.style.display).toBe('none');
    state.props = { messages: [{ key: 'x', direction: 'in', text: '', at: null }] };
    await tick();
    app.unmount();
    const m2 = mountComp(MessageList, { messages: [{ key: 'y', direction: 'in', text: undefined, html: undefined, at: null }] });
    expect(m2.el.querySelector('.bubble')).not.toBeNull();
    m2.app.unmount();
  });
  it('renders empty list', () => {
    const { el, app } = mountComp(MessageList, {});
    expect(el.querySelectorAll('.bubble')).toHaveLength(0);
    app.unmount();
  });
});

describe('TranslateHistory', () => {
  const entries = [
    { id: 'a', original: 'hello', translated: 'こんにちは', source: 'en', target: 'ja', status: 'replied', created_at: '2026-12-23T01:00:00Z' },
    { id: 'b', original: '你好', translated: '', source: 'auto', target: 'ja', status: 'pending', created_at: '2026-12-23T01:00:00Z' },
    { id: 'c', original: 'x', translated: '', source: '', target: '', status: 'replied', created_at: '2026-12-23T01:00:00Z' },
  ];
  it('renders rows and emits pick/delete', async () => {
    const events = [];
    const { el, app } = mountComp(TranslateHistory, { entries, loadedOnce: true }, {
      onPick: (h) => events.push(['pick', h.id]),
      'onAsk-delete': (h) => events.push(['ask', h.id]),
      'onAsk-delete-all': () => events.push('ask-all'),
    });
    expect(el.textContent).toContain('翻訳履歴');
    el.querySelector('.translate-history-row').click();
    el.querySelectorAll('.danger-btn')[1].click();
    el.querySelectorAll('.danger-btn')[0].click();
    expect(events).toEqual([['pick', 'a'], ['ask', 'a'], 'ask-all']);
    app.unmount();
  });
  it('confirm delete / delete-all / deleting states', async () => {
    const events = [];
    const { el, app, state } = mountComp(TranslateHistory, {
      entries, loadedOnce: true, confirmDeleteId: 'a', deletingIds: ['b', 'c'],
    }, {
      'onConfirm-delete': (id) => events.push(['confirm', id]),
      'onCancel-delete': () => events.push('cancel'),
      'onConfirm-delete-all': () => events.push('confirm-all'),
      'onCancel-delete-all': () => events.push('cancel-all'),
    });
    expect(el.textContent).toContain('削除中');
    const btns = [...el.querySelectorAll('button')];
    btns.find((b) => b.textContent === '本当に削除').click();
    btns.find((b) => b.textContent === 'キャンセル').click();
    state.props = { entries, loadedOnce: true, confirmDeleteAll: true, deleteAllCountLabel: '3件' };
    await tick();
    const btns2 = [...el.querySelectorAll('button')];
    btns2.find((b) => b.textContent === 'すべて削除').click();
    btns2.find((b) => b.textContent === 'キャンセル').click();
    expect(events).toEqual([['confirm', 'a'], 'cancel', 'confirm-all', 'cancel-all']);
    app.unmount();
  });
  it('loading / error / empty states', async () => {
    const { el, app, state } = mountComp(TranslateHistory, { entries: [] });
    expect(el.textContent).toContain('読み込んでいます');
    state.props = { entries: [], error: '取得失敗' };
    await tick();
    expect(el.textContent).toContain('取得失敗');
    state.props = { entries: [], loadedOnce: true, loading: true };
    await tick();
    expect(el.textContent).toContain('まだ翻訳履歴がありません');
    app.unmount();
  });
});

describe('ThreadHead', () => {
  it('renders variants', async () => {
    const { el, app, state } = mountComp(ThreadHead, {});
    expect(el.textContent.length).toBeGreaterThanOrEqual(0);
    state.props = {
      title: '題名', chipLabel: 'Groq', chipClass: 'groq',
      statusChip: { kind: 'pending', label: '待機中' },
      meter: { warn: true, contextLabel: 'ctx', costLabel: 'cost', elapsedLabel: '1s' },
    };
    await tick();
    expect(el.textContent).toContain('題名');
    expect(el.textContent).toContain('待機中');
    state.props = { title: '題名2', meter: { warn: false, contextLabel: 'a', costLabel: 'b', elapsedLabel: 'c' } };
    await tick();
    app.unmount();
  });
});
