import { describe, it, expect } from 'vitest';
import { sendErrorReason } from '../src/lib/sendError.js';

describe('sendErrorReason', () => {
  it('names the kind of failure in plain Japanese', () => {
    expect(sendErrorReason(new TypeError('Failed to fetch'))).toContain('ネットワーク');
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(sendErrorReason(abort)).toContain('時間内');
    expect(sendErrorReason(new Error('HTTP 503'))).toContain('一時的');
    expect(sendErrorReason(new Error('HTTP 403'))).toContain('HTTP 403');
    expect(sendErrorReason(new Error('text too long'))).toContain('長すぎ');
    expect(sendErrorReason(new Error('unauthorized'))).toContain('ログインの有効期限');
    expect(sendErrorReason(new Error('quota_exceeded'))).toContain('quota_exceeded');
    expect(sendErrorReason(null)).toContain('分かりません');
  });
});
