import { operationPageSchema, operationSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { phaseOf, settled } from '../src/features/actions/model/operations.ts';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market[0];
if (!first) throw new Error('the mock market is empty');
const { chain, protocol, variant, deployment, poolKey } = first.identity;
const pool = { type: 'pool', id: [chain, protocol, variant, deployment, poolKey.value].join('/') } as const;
const send = (body: object, key: string, at = BUILD_EPOCH) =>
  runtime.request('/v1/operations', { method: 'POST', body, idempotencyKey: key }, at);
const list = (query: string, at: number) =>
  operationPageSchema.parse(runtime.request(`/v1/operations?${query}`, {}, at).body).items;
const order = { side: 'buy', atUsd: '0.5', inputBasis: 'price' } as const;

describe('the mock operations, in the contract shape', () => {
  it('answers a sent operation as the contract reads it, and the same key with the same operation', () => {
    const body = { kind: 'swap', subjects: [pool], chain, summary: 'Swap' };
    const sent = operationSchema.parse(send(body, 'op-test-swap-1').body);
    expect([sent.status, sent.kind, sent.order, sent.detail]).toEqual(['submitted', 'swap', null, null]);
    expect(operationSchema.parse(send(body, 'op-test-swap-1').body).id).toBe(sent.id);
  });

  it.each([0, 9, 100])('rejects an operation with %i subjects', (count) => {
    const subjects = Array.from({ length: count }, (_, index) => ({ type: 'position', id: `position-${index}` }));
    expect(send({ kind: 'close', subjects, chain, summary: 'Close' }, `op-test-subjects-${count}`).status).toBe(400);
  });

  it('keeps all eight subjects of an accepted operation', () => {
    const subjects = Array.from({ length: 8 }, (_, index) => ({ type: 'position', id: `position-${index}` }));
    const response = send({ kind: 'close', subjects, chain, summary: 'Close' }, 'op-test-subjects-8');
    expect(response.status).toBe(202);
    expect(operationSchema.parse(response.body).subjects).toEqual(subjects);
  });

  it('lists a pool subject with its own operations, and filters open from final', () => {
    const sent = operationSchema.parse(
      send({ kind: 'zap', subjects: [pool], chain, summary: 'Zap' }, 'op-test-zap-1').body,
    );
    const later = BUILD_EPOCH + 600;
    const items = list(`subject=pool:${encodeURIComponent(pool.id)}`, later);
    expect(items.some((item) => item.id === sent.id)).toBe(true);
    expect(items.every((item, index) => index === 0 || (items[index - 1]?.createdAt ?? 0) >= item.createdAt)).toBe(
      true,
    );
    const open = list(`subject=pool:${encodeURIComponent(pool.id)}&status=open`, later);
    expect(
      open.every((item) => !['expired', 'abandoned', 'finalized', 'failed', 'dropped'].includes(item.status)),
    ).toBe(true);
  });

  it('takes a limit order only with its side and price, and no other kind with one', () => {
    expect(send({ kind: 'limit-order', subjects: [pool], chain, summary: 'Limit' }, 'op-test-limit-0').status).toBe(
      400,
    );
    expect(send({ kind: 'swap', subjects: [pool], chain, summary: 'Swap', order }, 'op-test-limit-1').status).toBe(400);
    const placed = operationSchema.parse(
      send({ kind: 'limit-order', subjects: [pool], chain, summary: 'Limit', order }, 'op-test-limit-2').body,
    );
    // Unplaced until its placement is included, then resting on the book.
    expect(placed.order).toEqual({ state: 'unplaced', filledPercent: '0', ...order });
    const later = operationSchema.parse(runtime.request(`/v1/operations/${placed.id}`, {}, BUILD_EPOCH + 600).body);
    expect([later.status, later.order?.state]).toEqual(['confirmed', 'resting']);
  });

  it('cancels a resting limit order once its cancel is included', () => {
    const placed = operationSchema.parse(
      send({ kind: 'limit-order', subjects: [pool], chain, summary: 'Limit', order }, 'op-test-cancel-1').body,
    );
    const rested = BUILD_EPOCH + 600;
    const cancel = {
      kind: 'cancel-order',
      subjects: [{ type: 'operation', id: placed.id }, pool],
      chain,
      summary: 'Cancel',
    };
    send(cancel, 'op-test-cancel-2', rested);
    const read = operationSchema.parse(runtime.request(`/v1/operations/${placed.id}`, {}, rested + 600).body);
    expect([read.status, read.order?.state, read.error?.code]).toEqual(['dropped', 'cancelled', 'cancelled']);
  });
});

describe('how a status reads', () => {
  it('says a review that expired or was abandoned was not sent, and ends watching it', () => {
    for (const status of ['expired', 'abandoned'] as const) {
      expect(phaseOf(status)).toBe('Not sent');
      expect(settled(status)).toBe(true);
    }
    expect([phaseOf('review'), settled('review')]).toEqual(['Sending', false]);
  });
});
