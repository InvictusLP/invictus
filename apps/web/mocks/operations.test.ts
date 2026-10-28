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
const wallet = `evm:0x${'4'.repeat(40)}`;
const common = { pool: first.identity, wallet, slippage: 'auto', speed: 'standard' } as const;
const swap = { kind: 'swap', ...common, sell: 'quote', amount: '1000000' } as const;
const zap = {
  kind: 'zap',
  ...common,
  amountBase: '0',
  amountQuote: '1000000',
  fund: 'tokens',
  balance: true,
  range: { mode: 'full' },
  strategy: 'spot',
} as const;
const limit = {
  kind: 'limit-order',
  pool: first.identity,
  wallet,
  side: 'buy',
  amount: '1000000',
  target: { basis: 'price', atUsd: '0.5' },
  inputBasis: 'price',
  expiresAt: null,
} as const;
const send = (body: object, key: string, at = BUILD_EPOCH) =>
  runtime.request('/v1/operations', { method: 'POST', body, idempotencyKey: key }, at);
const list = (query: string, at: number) =>
  operationPageSchema.parse(runtime.request(`/v1/operations?${query}`, {}, at).body).items;

describe('the mock operations, in the contract shape', () => {
  it('answers a sent operation as the contract reads it, and the same key with the same operation', () => {
    const sent = operationSchema.parse(send(swap, 'op-test-swap-1').body);
    expect([sent.status, sent.kind, sent.order, sent.detail, sent.wallet]).toEqual([
      'submitted',
      'swap',
      null,
      null,
      wallet,
    ]);
    expect(sent.subjects).toContainEqual(pool);
    expect(operationSchema.parse(send(swap, 'op-test-swap-1').body).id).toBe(sent.id);
  });

  it('refuses a request the contract does not take, such as an amount that is not base units', () => {
    expect(send({ ...swap, amount: '1.5' }, 'op-test-swap-2').status).toBe(400);
    expect(send({ kind: 'swap', subjects: [pool], chain, summary: 'Swap' }, 'op-test-swap-3').status).toBe(400);
  });

  it.each([0, 9, 100])('rejects an operation with %i subjects', (count) => {
    const subjects = Array.from({ length: count }, (_, index) => ({ type: 'position', id: `position-${index}` }));
    expect(send({ kind: 'close', subjects, chain, summary: 'Close' }, `op-test-subjects-${count}`).status).toBe(400);
  });

  it('names every position of a batch on its operation', () => {
    const positionIds = Array.from({ length: 20 }, (_, index) => `position-${index}`);
    const close = { kind: 'close', positionIds, exitAsset: 'auto', slippage: 'auto', speed: 'standard' };
    const response = send(close, 'op-test-subjects-20');
    expect(response.status).toBe(202);
    expect(operationSchema.parse(response.body).subjects).toEqual(positionIds.map((id) => ({ type: 'position', id })));
  });

  it('lists a pool subject with its own operations, and filters open from final', () => {
    const sent = operationSchema.parse(send(zap, 'op-test-zap-1').body);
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

  it('carries the side and price of a limit order on its order', () => {
    const placed = operationSchema.parse(send(limit, 'op-test-limit-2').body);
    // Unplaced until its placement is included, then resting on the book.
    expect(placed.order).toEqual({
      state: 'unplaced',
      filledPercent: '0',
      side: 'buy',
      atUsd: '0.5',
      inputBasis: 'price',
    });
    const later = operationSchema.parse(runtime.request(`/v1/operations/${placed.id}`, {}, BUILD_EPOCH + 600).body);
    expect([later.status, later.order?.state]).toEqual(['confirmed', 'resting']);
  });

  it('cancels a resting limit order once its cancel is included', () => {
    const placed = operationSchema.parse(send(limit, 'op-test-cancel-1').body);
    const rested = BUILD_EPOCH + 600;
    const cancel = { kind: 'cancel-order', operationId: placed.id };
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
