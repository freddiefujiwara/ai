// 下書き退避 (lib/draft.js) の単体テスト。
// 再読み込みをまたぐ退避→復元の往復と、復元は一度きりであること、
// 退避が無い・フラグが無い場合は何も出ないことを固定する。
import { describe, it, expect } from 'vitest';
import { draftKey, saveDrafts, takeDrafts, clearDrafts } from '../src/lib/draft.js';

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    has: (k) => map.has(k),
  };
}

const PROD = {};
const STAGING = { VITE_STAGING: '1' };

describe('会話ごとの下書き', () => {
  it('convDrafts だけでも退避され、空の文は捨てて取り出せる', () => {
    const storage = fakeStorage();
    saveDrafts({ translateInput: '', draft: '', convDrafts: { c1: 'A', c2: '', __new__: '新規' } }, storage, PROD);
    expect(takeDrafts(storage, PROD).convDrafts).toEqual({ c1: 'A', __new__: '新規' });
  });
});

describe('draftKey', () => {
  it('本番とステージングでキーを分ける', () => {
    expect(draftKey(PROD)).toBe('ai:draft:v1');
    expect(draftKey(STAGING)).toBe('ai:draft:v1:staging');
  });
});

describe('saveDrafts / takeDrafts', () => {
  it('退避した下書きがそのまま取り出せる', () => {
    const storage = fakeStorage();
    saveDrafts(
      { translateInput: '翻訳したい文', draft: '会話への入力', path: '/ai/translate/auto-en' },
      storage,
      PROD
    );
    expect(takeDrafts(storage, PROD)).toEqual({
      translateInput: '翻訳したい文',
      draft: '会話への入力',
      convDrafts: {},
      path: '/ai/translate/auto-en',
    });
  });

  it('取り出すとキーが消え、二度目は null (復元は一度きり)', () => {
    const storage = fakeStorage();
    saveDrafts({ translateInput: '文', draft: '', path: '/ai/' }, storage, PROD);
    expect(takeDrafts(storage, PROD)).not.toBeNull();
    expect(storage.has(draftKey(PROD))).toBe(false);
    expect(takeDrafts(storage, PROD)).toBeNull();
  });

  it('退避が無ければ null', () => {
    expect(takeDrafts(fakeStorage(), PROD)).toBeNull();
  });

  it('空の下書きを退避すると、前の退避も消える (送信完了の文は残らない)', () => {
    const storage = fakeStorage();
    saveDrafts({ translateInput: '文', draft: '入力', path: '/ai/' }, storage, PROD);
    saveDrafts({ translateInput: '', draft: '', path: '/ai/' }, storage, PROD);
    expect(storage.has(draftKey(PROD))).toBe(false);
    expect(takeDrafts(storage, PROD)).toBeNull();
  });

  it('saved フラグの無いデータは復元対象にしない', () => {
    const storage = fakeStorage();
    storage.setItem(draftKey(PROD), JSON.stringify({ translateInput: '文', draft: '', path: '/ai/' }));
    expect(takeDrafts(storage, PROD)).toBeNull();
  });

  it('壊れた JSON は null で、キーは消える', () => {
    const storage = fakeStorage();
    storage.setItem(draftKey(PROD), '{not json');
    expect(takeDrafts(storage, PROD)).toBeNull();
    expect(storage.has(draftKey(PROD))).toBe(false);
  });

  it('文字列でない値は空として扱う', () => {
    const storage = fakeStorage();
    saveDrafts({ translateInput: 42, draft: null, path: '/ai/' }, storage, PROD);
    expect(takeDrafts(storage, PROD)).toBeNull();
  });

  it('本番で退避した下書きはステージング側からは見えない', () => {
    const storage = fakeStorage();
    saveDrafts({ translateInput: '文', draft: '', path: '/ai/' }, storage, PROD);
    expect(takeDrafts(storage, STAGING)).toBeNull();
    expect(takeDrafts(storage, PROD)).not.toBeNull();
  });

  it('storage が例外を投げても呼び出し側へは伝わらない', () => {
    const broken = {
      getItem() { throw new Error('denied'); },
      setItem() { throw new Error('denied'); },
      removeItem() { throw new Error('denied'); },
    };
    expect(() => saveDrafts({ translateInput: '文', draft: '', path: '/ai/' }, broken, PROD)).not.toThrow();
    expect(takeDrafts(broken, PROD)).toBeNull();
    expect(() => clearDrafts(broken, PROD)).not.toThrow();
  });
});

describe('clearDrafts', () => {
  it('退避を破棄すると取り出せなくなる', () => {
    const storage = fakeStorage();
    saveDrafts({ translateInput: '文', draft: '', path: '/ai/' }, storage, PROD);
    clearDrafts(storage, PROD);
    expect(takeDrafts(storage, PROD)).toBeNull();
  });
});
