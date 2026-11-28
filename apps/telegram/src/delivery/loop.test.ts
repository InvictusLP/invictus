import type { Delivery } from '@invictus/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryApi } from '../api/client.ts';
import { deliverPass } from './loop.ts';
import type { Sender, SendOutcome } from './telegram.ts';

const delivery = (n: number): Delivery => ({
  id: `delivery-${n}`,
  telegramUser: '7',
  kind: 'alert',
  text: `m${n}`,
  href: null,
  createdAt: 1_800_000_000 + n,
});
const SENT: SendOutcome = { kind: 'sent' };

const setup = (items: Delivery[], outcomes: SendOutcome[] = [], acks: boolean[] = []) => {
  const api: DeliveryApi = {
    pending: vi.fn(async () => items),
    ack: vi.fn(async () => acks.shift() ?? true),
  };
  const send = vi.fn<Sender>(async () => outcomes.shift() ?? SENT);
  const sentIds = new Set<string>();
  const run = () => deliverPass({ api, send, sentIds, pageSize: 20, sentMemory: 2 });
  return { api, send, sentIds, run };
};

describe('deliverPass', () => {
  it('sends oldest first and acknowledges each after its send', async () => {
    const { api, send, run } = setup([delivery(1), delivery(2)]);
    expect(await run()).toEqual({ sent: 2, dropped: 0, waitMs: null });
    expect(send.mock.calls.map((call) => call[1])).toEqual(['m1', 'm2']);
    expect(vi.mocked(api.ack).mock.calls.map((call) => call[0])).toEqual(['delivery-1', 'delivery-2']);
    expect(send.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.ack).mock.invocationCallOrder[0] ?? 0);
  });

  it('does not send twice when an acknowledgement failed: the next pass only acknowledges', async () => {
    const { api, send, run } = setup([delivery(1)], [], [false, true]);
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await run()).toEqual({ sent: 0, dropped: 0, waitMs: null });
    expect(send).toHaveBeenCalledTimes(1);
    expect(api.ack).toHaveBeenCalledTimes(2);
  });

  it('acknowledges a message that can never be sent, and counts it dropped', async () => {
    const { api, run } = setup([delivery(1)], [{ kind: 'dropped' }]);
    expect(await run()).toEqual({ sent: 0, dropped: 1, waitMs: null });
    expect(api.ack).toHaveBeenCalledWith('delivery-1');
  });

  it('stops at a retry, leaves it and the rest pending, and says how long to wait', async () => {
    const { api, send, run } = setup([delivery(1), delivery(2), delivery(3)], [SENT, { kind: 'retry', afterMs: 9000 }]);
    expect(await run()).toEqual({ sent: 1, dropped: 0, waitMs: 9000 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.ack).mock.calls.map((call) => call[0])).toEqual(['delivery-1']);
  });

  it('keeps what it remembers bounded', async () => {
    const { sentIds, run } = setup([1, 2, 3, 4].map(delivery), [], [false, false, false, false]);
    await run();
    expect([...sentIds]).toEqual(['delivery-3', 'delivery-4']);
  });

  it('lets a failed pull through, sending nothing', async () => {
    const api: DeliveryApi = { pending: async () => Promise.reject(new Error('down')), ack: vi.fn() };
    const send = vi.fn();
    await expect(deliverPass({ api, send, sentIds: new Set(), pageSize: 20, sentMemory: 5 })).rejects.toThrow('down');
    expect(send).not.toHaveBeenCalled();
  });
});
