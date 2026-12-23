// main.js は import 時に App を #app へマウントし、staging ビルドでは
// バナーを出す。ダミーのセッションなし状態で確認する。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('main', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, '', '/ai/');
    window.scrollTo = vi.fn();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    document.body.innerHTML = '';
  });
  it('mounts the app without a staging banner', async () => {
    vi.stubEnv('BASE_URL', '/ai/');
    vi.stubEnv('VITE_STAGING', '');
    await import('../src/main.js');
    expect(document.getElementById('app').textContent.length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('STAGING｜');
  }, 30000);
  it('shows the staging banner in a staging build', async () => {
    vi.stubEnv('BASE_URL', '/ai/staging/');
    vi.stubEnv('VITE_STAGING', '1');
    window.history.replaceState(null, '', '/ai/staging/');
    await import('../src/main.js');
    expect(document.body.textContent).toContain('STAGING｜');
    expect(document.getElementById('app').textContent.length).toBeGreaterThan(0);
  }, 30000);
});
