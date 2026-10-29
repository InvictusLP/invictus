import {
  type OperationRequest,
  operationPageSchema,
  operationSchema,
  problemSchema,
  type SigningPlan,
  signingPlanSchema,
  stepUpChallengeSchema,
  stepUpGrantSchema,
} from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { phaseOf, settled } from '../src/features/actions/model/operations.ts';
import { planProblem } from '../src/features/actions/model/signing.ts';
import { BUILD_EPOCH, MOCK_SEED } from './config.ts';
import { dayNumber, generateLedger, WALLETS } from './data/portfolio.ts';
import { planOf, reviewOf } from './handlers/operation-review.ts';
import { createMockRuntime } from './runtime.ts';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const positionIds = generateLedger(MOCK_SEED, runtime.market, dayNumber(BUILD_EPOCH))
  .slice(0, 20)
  .map((position) => position.id);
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
/** Sends, confirms with every acknowledgement and signs each step, as the user does; answers the operation. */
const sendAndSign = (body: object, key: string, at = BUILD_EPOCH) => {
  const made = operationSchema.parse(send(body, key, at).body);
  const review = made.review;
  if (!review) throw new Error('no review');
  const confirm = runtime.request(
    `/v1/operations/${made.id}/confirm`,
    { method: 'POST', body: { reviewHash: review.hash, acknowledged: review.acknowledgements.map((item) => item.id) } },
    at,
  );
  const plan = signingPlanSchema.parse(confirm.body);
  let last = made;
  for (const item of plan.toSign)
    last = operationSchema.parse(
      runtime.request(
        `/v1/operations/${made.id}/transactions/${item.index}`,
        { method: 'POST', body: { bytes: `signed-${item.index}` } },
        at,
      ).body,
    );
  return last;
};
const list = (query: string, at: number) =>
  operationPageSchema.parse(runtime.request(`/v1/operations?${query}`, {}, at).body).items;

describe('the mock operations, in the contract shape', () => {
  it('answers a sent operation as the contract reads it, and the same key with the same operation', () => {
    const sent = operationSchema.parse(send(swap, 'op-test-swap-1').body);
    expect(sent.review?.transactions.length).toBeGreaterThan(0);
    expect([sent.status, sent.kind, sent.order, sent.detail, sent.wallet]).toEqual([
      'review',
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
    const close = { kind: 'close', positionIds, exitAsset: 'auto', slippage: 'auto', speed: 'standard' };
    const response = send(close, 'op-test-subjects-20');
    expect(response.status).toBe(202);
    expect(operationSchema.parse(response.body).subjects).toEqual(positionIds.map((id) => ({ type: 'position', id })));
  });

  it.each([
    {
      kind: 'add',
      positionId: 'missing-target',
      amountBase: '1',
      amountQuote: '0',
      fund: 'tokens',
      balance: true,
      slippage: 'auto',
      speed: 'standard',
    },
    {
      kind: 'remove',
      positionId: 'missing-target',
      percent: '25',
      exitAsset: 'auto',
      slippage: 'auto',
      speed: 'standard',
    },
    {
      kind: 'rebalance',
      positionId: 'missing-target',
      range: { lowPercent: '-5', highPercent: '5' },
      strategy: 'spot',
      slippage: 'auto',
      speed: 'standard',
    },
    {
      kind: 'close',
      positionIds: [positionIds[0] as string, 'missing-target'],
      exitAsset: 'auto',
      slippage: 'auto',
      speed: 'standard',
    },
    {
      kind: 'claim-fees',
      target: { positionIds: [positionIds[0] as string, 'missing-target'] },
      exitAsset: 'auto',
      speed: 'standard',
    },
    { kind: 'cancel-order', operationId: 'missing-target' },
  ] satisfies OperationRequest[])('rejects a $kind with a missing target before accepting it', (request) => {
    const response = send(request, `op-test-missing-${request.kind}`);
    expect(response.status).toBe(404);
    expect(response.headers?.['content-type']).toBe('application/problem+json');
    expect(problemSchema.parse(response.body)).toMatchObject({ status: 404, code: 'not_found' });
    const subject = request.kind === 'cancel-order' ? 'operation' : 'position';
    expect(list(`subject=${subject}:missing-target`, BUILD_EPOCH + 600)).toEqual([]);
  });

  it('does not reserve an idempotency key for a missing target', () => {
    const close = {
      kind: 'close',
      positionIds: ['missing-target'],
      exitAsset: 'auto',
      slippage: 'auto',
      speed: 'standard',
    };
    expect(send(close, 'op-test-missing-retry').status).toBe(404);
    const response = send({ ...close, positionIds }, 'op-test-missing-retry');
    expect(response.status).toBe(202);
    expect(operationSchema.parse(response.body).subjects).toHaveLength(20);
  });

  it('rejects cancellation of an operation that is not a limit order', () => {
    const operation = operationSchema.parse(send(swap, 'op-test-cancel-swap').body);
    const response = send({ kind: 'cancel-order', operationId: operation.id }, 'op-test-cancel-not-order');
    expect(response.status).toBe(404);
    expect(problemSchema.parse(response.body).code).toBe('not_found');
  });

  it('lists a pool subject with its own operations, and filters open from final', () => {
    const sent = sendAndSign(zap, 'op-test-zap-1');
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
    const placed = sendAndSign(limit, 'op-test-limit-2');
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
    const placed = sendAndSign(limit, 'op-test-cancel-1');
    const rested = BUILD_EPOCH + 600;
    const cancel = { kind: 'cancel-order', operationId: placed.id };
    const cancellation = sendAndSign(cancel, 'op-test-cancel-2', rested);
    expect(cancellation).toMatchObject({
      chain: placed.chain,
      wallet: placed.wallet,
      subjects: [{ type: 'operation', id: placed.id }],
    });
    const included = operationSchema.parse(runtime.request(`/v1/operations/${cancellation.id}`, {}, rested + 600).body);
    expect(included.status).toBe('finalized');
    expect(included.txHash).not.toBeNull();
    expect(included.includedAt).not.toBeNull();
    const read = operationSchema.parse(runtime.request(`/v1/operations/${placed.id}`, {}, rested + 600).body);
    expect([read.status, read.order?.state, read.error?.code]).toEqual(['dropped', 'cancelled', 'cancelled']);
  });
});

describe('the review, the one confirmation and the signing', () => {
  it.each([
    ['eip155:1', '1.8000'],
    ['eip155:8453', '0.0360'],
    ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', '0.0027'],
    ['eip155:999999', null],
  ])('reports the network fee for %s without inventing unknown fees', (chain, value) => {
    const reviewed = reviewOf(
      {
        id: 'fee-test',
        kind: 'zap',
        chain,
        address: chain.startsWith('solana:')
          ? 'So11111111111111111111111111111111111111112'
          : wallet.slice('evm:'.length),
        slippage: 'auto',
        steps: ['approve', 'swap', 'mint'],
      },
      BUILD_EPOCH,
    );
    expect(reviewed.fees.networkUsd).toEqual(
      value === null
        ? { status: 'unavailable', reason: 'not-applicable' }
        : { status: 'exact', value, observedAt: BUILD_EPOCH },
    );
  });

  it.each([
    ['eip155:8453', `0x${'4'.repeat(40)}`],
    ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'So11111111111111111111111111111111111111112'],
  ])('answers a plan on %s that the terminal checks against its review and accepts', (chain, from) => {
    const reviewed = { id: 'plan-test', kind: 'swap', chain, address: from, slippage: 'auto', steps: [] } as const;
    const review = reviewOf(reviewed, BUILD_EPOCH);
    const plan = { operation: { id: reviewed.id }, ...planOf(reviewed, review, BUILD_EPOCH) };
    const family = chain.startsWith('solana:') ? 'solana' : 'evm';
    expect(
      planProblem(
        { id: reviewed.id, wallet: `${family}:${from}` },
        review,
        plan as unknown as SigningPlan,
        BUILD_EPOCH,
      ),
    ).toBeNull();
  });

  const confirm = (id: string, body: object) =>
    runtime.request(`/v1/operations/${id}/confirm`, { method: 'POST', body }, BUILD_EPOCH);

  it('confirms only the review it names, with every acknowledgement ticked', () => {
    const made = operationSchema.parse(send(limit, 'op-test-review-1').body);
    const review = made.review;
    if (!review) throw new Error('no review');
    expect(review.acknowledgements.length).toBeGreaterThan(0);
    expect(confirm(made.id, { reviewHash: '0'.repeat(64), acknowledged: [] }).status).toBe(409);
    expect(confirm(made.id, { reviewHash: review.hash, acknowledged: [] }).status).toBe(422);
    const plan = signingPlanSchema.parse(
      confirm(made.id, { reviewHash: review.hash, acknowledged: review.acknowledgements.map((item) => item.id) }).body,
    );
    expect(plan.toSign.map((item) => item.index)).toEqual(review.transactions.map((item) => item.index));
    expect(plan.toSign.every((item) => item.from === wallet.split(':')[1])).toBe(true);
  });

  it('takes the signed steps in order only, and goes to the chain once all are in', () => {
    const made = operationSchema.parse(send(zap, 'op-test-review-2').body);
    const review = made.review;
    if (!review) throw new Error('no review');
    const plan = signingPlanSchema.parse(confirm(made.id, { reviewHash: review.hash, acknowledged: [] }).body);
    const step = (index: number) =>
      runtime.request(
        `/v1/operations/${made.id}/transactions/${index}`,
        { method: 'POST', body: { bytes: 'signed' } },
        BUILD_EPOCH,
      );
    if (plan.toSign.length > 1) expect(step(1).status).toBe(409);
    for (const item of plan.toSign) expect(step(item.index).status).toBe(202);
    const read = operationSchema.parse(runtime.request(`/v1/operations/${made.id}`, {}, BUILD_EPOCH + 600).body);
    expect(['finalized', 'confirmed']).toContain(read.status);
  });

  it('closes a review that was never signed, and never one that was', () => {
    const made = operationSchema.parse(send(swap, 'op-test-review-3').body);
    expect(runtime.request(`/v1/operations/${made.id}`, { method: 'DELETE' }).status).toBe(204);
    expect(operationSchema.parse(runtime.request(`/v1/operations/${made.id}`).body).status).toBe('abandoned');
    const signed = sendAndSign(swap, 'op-test-review-4');
    expect(runtime.request(`/v1/operations/${signed.id}`, { method: 'DELETE' }).status).toBe(409);
  });

  it('asks a step-up before an outside send, and refuses to confirm without it', () => {
    const made = operationSchema.parse(
      send({ kind: 'send', wallet, chain, token: 'native', amount: '1', to: `0x${'5'.repeat(40)}` }, 'op-test-review-5')
        .body,
    );
    const review = made.review;
    if (!review) throw new Error('no review');
    expect(review.stepUpRequired).toBe(true);
    const acknowledged = review.acknowledgements.map((item) => item.id);
    expect(confirm(made.id, { reviewHash: review.hash, acknowledged }).status).toBe(403);

    const grant = (operationId: string, signer: string = WALLETS[0]?.address ?? '') => {
      const challenge = stepUpChallengeSchema.parse(
        runtime.request('/v1/me/step-up', { method: 'POST', body: { action: 'send', operationId } }).body,
      );
      const answer = runtime.request(`/v1/me/step-up/${challenge.challengeId}`, {
        method: 'POST',
        body: { address: signer, signature: 'signed' },
      });
      return answer.status === 200 ? stepUpGrantSchema.parse(answer.body).stepUpId : answer.status;
    };
    expect(grant(made.id, `0x${'9'.repeat(40)}`)).toBe(403);
    const other = grant('op-another-1');
    expect(confirm(made.id, { reviewHash: review.hash, acknowledged, stepUpId: other }).status).toBe(403);
    const proof = grant(made.id);
    expect(confirm(made.id, { reviewHash: review.hash, acknowledged, stepUpId: proof }).status).toBe(200);
  });

  it('spends a step-up proof once', () => {
    const made = operationSchema.parse(
      send({ kind: 'send', wallet, chain, token: 'native', amount: '1', to: `0x${'5'.repeat(40)}` }, 'op-test-review-6')
        .body,
    );
    const review = made.review;
    if (!review) throw new Error('no review');
    const challenge = stepUpChallengeSchema.parse(
      runtime.request('/v1/me/step-up', { method: 'POST', body: { action: 'send', operationId: made.id } }).body,
    );
    const { stepUpId } = stepUpGrantSchema.parse(
      runtime.request(`/v1/me/step-up/${challenge.challengeId}`, {
        method: 'POST',
        body: { address: WALLETS[0]?.address, signature: 'signed' },
      }).body,
    );
    const body = { reviewHash: review.hash, acknowledged: review.acknowledgements.map((item) => item.id), stepUpId };
    expect(confirm(made.id, { ...body, stepUpId: 'su-unknown-grant' }).status).toBe(403);
    expect(confirm(made.id, body).status).toBe(200);
    expect(
      runtime.request(`/v1/me/step-up/${challenge.challengeId}`, {
        method: 'POST',
        body: { address: WALLETS[0]?.address, signature: 'signed' },
      }).status,
    ).toBe(404);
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
