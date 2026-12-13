import { describe, it, expect } from 'vitest';
import { checkPreview } from '../e2e/wait-preview.mjs';

// e2e/wait-preview.mjs の1回分の判定。fetch は差し替え、すべて
// ダミーの応答。本物のネットワークには出ない。

const COMMIT = 'a'.repeat(40);
const GOOD_404 = '<html>spa-github-pages 方式 var keep = segments[1] === \'staging\' ? 2 : 1;</html>';

function fakeFetch({ versionStatus = 200, versionBody = { commit: COMMIT }, deepStatus = 404, deepBody = GOOD_404 } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (url.includes('/version.json')) {
      return {
        ok: versionStatus >= 200 && versionStatus < 300,
        status: versionStatus,
        json: async () => versionBody,
      };
    }
    return { status: deepStatus, text: async () => deepBody };
  };
  impl.calls = calls;
  return impl;
}

describe('checkPreview', () => {
  it('is ready when version.json matches and deep links serve the SPA 404', async () => {
    const r = await checkPreview({ base: 'https://example.invalid/ai/staging', expectCommit: COMMIT, fetchImpl: fakeFetch() });
    expect(r.ready).toBe(true);
    expect(r.versionOk).toBe(true);
    expect(r.deepLinkOk).toBe(true);
    expect(r.detail).toEqual([]);
  });

  it('is not ready while the deploy still serves the previous commit', async () => {
    const fetchImpl = fakeFetch({ versionBody: { commit: 'b'.repeat(40) } });
    const r = await checkPreview({ base: 'https://example.invalid/ai/staging', expectCommit: COMMIT, fetchImpl });
    expect(r.ready).toBe(false);
    expect(r.versionOk).toBe(false);
    expect(r.deepLinkOk).toBe(true);
  });

  it('is not ready while version.json itself is missing (pre-existing deploy)', async () => {
    const fetchImpl = fakeFetch({ versionStatus: 404, versionBody: null });
    const r = await checkPreview({ base: 'https://example.invalid/ai/staging', expectCommit: COMMIT, fetchImpl });
    expect(r.ready).toBe(false);
    expect(r.versionOk).toBe(false);
  });

  it('is not ready on an empty 404 body (the 2026-12-14 failure mode)', async () => {
    const fetchImpl = fakeFetch({ deepBody: '' });
    const r = await checkPreview({ base: 'https://example.invalid/ai/staging', expectCommit: COMMIT, fetchImpl });
    expect(r.ready).toBe(false);
    expect(r.deepLinkOk).toBe(false);
    expect(r.detail.join(' ')).toContain('深リンク');
  });

  it('is not ready when a deep link does not return 404', async () => {
    const fetchImpl = fakeFetch({ deepStatus: 200, deepBody: GOOD_404 });
    const r = await checkPreview({ base: 'https://example.invalid/ai/staging', expectCommit: COMMIT, fetchImpl });
    expect(r.ready).toBe(false);
    expect(r.deepLinkOk).toBe(false);
  });

  it('uses a fresh probe path on every check (no CDN cache reuse)', async () => {
    const fetchImpl = fakeFetch();
    let now = 1000;
    await checkPreview({ base: 'https://example.invalid/ai/staging', expectCommit: COMMIT, fetchImpl, now: () => now });
    await checkPreview({ base: 'https://example.invalid/ai/staging', expectCommit: COMMIT, fetchImpl, now: () => (now += 1) });
    const probes = fetchImpl.calls.filter((u) => u.includes('e2e-probe-'));
    expect(probes).toHaveLength(2);
    expect(probes[0]).not.toBe(probes[1]);
  });
});
