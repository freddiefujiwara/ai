import { describe, it, expect, vi, afterEach } from 'vitest';
import { withRetry, withTimeout } from '../src/lib/retry.js';

afterEach(() => vi.useRealTimers());

describe('withRetry', () => {
  it('returns the first success without retrying', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withRetry(fn)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries a retryable failure once, then succeeds', async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error('net')).mockResolvedValue('ok');
    await expect(withRetry(fn, { retryDelayMs: 1, isRetryable: () => true })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('throws immediately when the failure is not retryable', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('bad'));
    await expect(withRetry(fn, { retryDelayMs: 1 })).rejects.toThrow('bad');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after the retry budget is spent', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('net'));
    await expect(withRetry(fn, { retries: 2, retryDelayMs: 1, isRetryable: () => true })).rejects.toThrow('net');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe('withTimeout', () => {
  it('resolves with the value when fast enough', async () => {
    await expect(withTimeout(Promise.resolve(5), 50)).resolves.toBe(5);
  });

  it('propagates the original rejection', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 50)).rejects.toThrow('boom');
  });

  it('rejects with timeout when the promise hangs', async () => {
    vi.useFakeTimers();
    const p = withTimeout(new Promise(() => {}), 1000);
    const assertion = expect(p).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });
});
