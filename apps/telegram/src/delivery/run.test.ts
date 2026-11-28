import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDelivery } from './run.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('startDelivery', () => {
  it('runs a pass at once and then every pollMs, one at a time, and stops', async () => {
    const pending = vi.fn(async () => []);
    const run = startDelivery({
      api: { pending, ack: vi.fn() },
      send: vi.fn(),
      pollMs: 1000,
      onError: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2500);
    expect(pending).toHaveBeenCalledTimes(3);
    await run.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(pending).toHaveBeenCalledTimes(3);
  });

  it('reports a failed pass without detail and carries on', async () => {
    const onError = vi.fn();
    const pending = vi.fn().mockRejectedValueOnce(new Error('secret detail')).mockResolvedValue([]);
    const run = startDelivery({ api: { pending, ack: vi.fn() }, send: vi.fn(), pollMs: 1000, onError });
    await vi.advanceTimersByTimeAsync(1200);
    expect(onError).toHaveBeenCalledWith();
    expect(pending).toHaveBeenCalledTimes(2);
    await run.stop();
  });

  it('waits as long as Telegram asked when that is longer than the poll', async () => {
    const pending = vi.fn(async () => [
      { id: 'delivery-1', telegramUser: '7', kind: 'alert' as const, text: 't', href: null, createdAt: 1_800_000_000 },
    ]);
    const send = vi.fn(async () => ({ kind: 'retry' as const, afterMs: 5000 }));
    const run = startDelivery({ api: { pending, ack: vi.fn() }, send, pollMs: 1000, onError: vi.fn() });
    await vi.advanceTimersByTimeAsync(4000);
    expect(pending).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(pending).toHaveBeenCalledTimes(2);
    await run.stop();
  });
});
