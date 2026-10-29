import { operationSchema, signingPlanSchema } from '@invictus/contracts';
import { address, getCompiledTransactionMessageEncoder } from '@solana/kit';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from '../../../../mocks/config.ts';
import { createMockRuntime } from '../../../../mocks/runtime.ts';
import { limitProblem, planProblem, reviewProblem } from './signing.ts';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market.find((pool) => pool.identity.chain.startsWith('eip155:'));
if (!first) throw new Error('the mock market has no EVM pool');
const wallet = `evm:0x${'4'.repeat(40)}`;
const zap = {
  kind: 'zap',
  pool: first.identity,
  wallet,
  amountBase: '0',
  amountQuote: '1000000',
  fund: 'tokens',
  balance: true,
  range: { mode: 'full' },
  strategy: 'spot',
  slippage: 'auto',
  speed: 'standard',
};
const operation = operationSchema.parse(
  runtime.request('/v1/operations', { method: 'POST', body: zap, idempotencyKey: 'op-signing-test' }, BUILD_EPOCH).body,
);
const review = operation.review;
if (!review) throw new Error('no review');
const plan = signingPlanSchema.parse(
  runtime.request(
    `/v1/operations/${operation.id}/confirm`,
    { method: 'POST', body: { reviewHash: review.hash, acknowledged: [] } },
    BUILD_EPOCH,
  ).body,
);
const now = BUILD_EPOCH;
const [item] = plan.toSign;
if (item?.format !== 'evm-tx') throw new Error('no EVM item');
const withItem = (changed: object) => ({ ...plan, toSign: [{ ...item, ...changed }, ...plan.toSign.slice(1)] });

describe('the check before signing', () => {
  it('signs the plan of the review the user confirmed', () => {
    expect(planProblem(operation, review, plan, now)).toBeNull();
  });

  it('refuses a plan of another operation, with a step missing, twice or not reviewed', () => {
    expect(planProblem(operation, review, { ...plan, operation: { ...plan.operation, id: 'op-other-1' } }, now)).toBe(
      'The plan is for another operation',
    );
    expect(planProblem(operation, review, { ...plan, toSign: plan.toSign.slice(1) }, now)).toBe(
      'The plan does not have every reviewed step',
    );
    expect(planProblem(operation, review, { ...plan, toSign: [item, item, ...plan.toSign.slice(2)] }, now)).toBe(
      'The plan names a step twice',
    );
    expect(planProblem(operation, review, withItem({ index: 9 }), now)).toBe('Step 10 was not in the review');
  });

  it('refuses a step from another wallet, on another chain, to an unreviewed contract, or past its time', () => {
    expect(planProblem(operation, review, withItem({ from: `0x${'9'.repeat(40)}` }), now)).toBe(
      'Step 1 is from another wallet',
    );
    expect(planProblem(operation, review, withItem({ evmTx: { ...item.evmTx, chainId: 999_999 } }), now)).toBe(
      'Step 1 is on another chain',
    );
    expect(planProblem(operation, review, withItem({ evmTx: { ...item.evmTx, to: `0x${'6'.repeat(40)}` } }), now)).toBe(
      'Step 1 calls a contract the review did not show',
    );
    expect(planProblem(operation, review, plan, item.signBy)).toBe('The time to sign has passed');
  });

  it('refuses an operation that names no wallet', () => {
    expect(planProblem({ ...operation, wallet: null }, review, plan, now)).toBe(
      'The operation names no wallet to sign with',
    );
  });

  it('refuses EVM transactions when the review has no decoded target', () => {
    for (const decoded of [[], [{ label: 'unknown', token: null, units: null, to: null }]]) {
      const unread = {
        ...review,
        transactions: review.transactions.map((step) => (step.index === item.index ? { ...step, decoded } : step)),
      };
      expect(planProblem(operation, unread, plan, now)).toContain('contract the review did not show');
      expect(
        planProblem(operation, unread, withItem({ format: 'evm-request', evmRequest: item.evmTx }), now),
      ).toContain('contract the review did not show');
    }
  });

  it('refuses swapped steps and a missing, forward or skipped sendAfter dependency', () => {
    const [first, second, ...rest] = plan.toSign;
    if (!first || !second) throw new Error('expected a plan with multiple steps');
    expect(planProblem(operation, review, { ...plan, toSign: [second, first, ...rest] }, now)).toContain('step order');
    expect(planProblem(operation, review, withItem({ sendAfter: 0 }), now)).toContain('step order');
    for (const sendAfter of [null, 1, 2]) {
      expect(
        planProblem(operation, review, { ...plan, toSign: [first, { ...second, sendAfter }, ...rest] }, now),
      ).toContain('step order');
    }
  });

  it('binds every Solana instruction to reviewed program IDs and refuses unreadable transactions', () => {
    const chain = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
    const signer = address('11111111111111111111111111111111');
    const program = address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4');
    const shown = {
      index: 0,
      step: item.step,
      chain,
      decoded: [{ label: item.step, token: null, units: null, to: program }],
    };
    const solanaReview = { ...review, transactions: [shown] };
    const check = (transaction: string, targets = solanaReview) =>
      planProblem(
        { ...operation, wallet: `solana:${signer}` },
        targets,
        {
          ...plan,
          toSign: [
            { ...item, chain, from: signer, format: 'solana-tx', solanaTx: { transaction, lastValidBlockHeight: 1 } },
          ],
        },
        now,
      );
    const transaction = (programs: number[]) => {
      const message = getCompiledTransactionMessageEncoder().encode({
        version: 'legacy',
        header: { numSignerAccounts: 1, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 1 },
        staticAccounts: [signer, program],
        lifetimeToken: signer,
        instructions: programs.map((programAddressIndex) => ({ programAddressIndex })),
      });
      // One zeroed signature followed by the encoded message: synthetic, never broadcast.
      return btoa(String.fromCharCode(1, ...new Uint8Array(64), ...message));
    };
    expect(check(transaction([1]))).toBeNull();
    expect(check(transaction([1, 0]))).toContain('program the review did not show');
    expect(check(transaction([2]))).toContain('program the review did not show');
    expect(check(transaction([]))).toContain('program the review did not show');
    expect(check(btoa('unreadable'))).toContain('could not be checked');
    expect(check(transaction([1]), { ...solanaReview, transactions: [{ ...shown, decoded: [] }] })).toContain(
      'program the review did not show',
    );
  });

  it('never confirms a blocked review, a busy wallet, or one that asks a step-up or MFA it cannot give', () => {
    expect(reviewProblem(review)).toBeNull();
    expect(reviewProblem({ ...review, blocks: [{ code: 'honeypot', reason: 'The token cannot be sold' }] })).toBe(
      'The token cannot be sold',
    );
    expect(reviewProblem({ ...review, walletBusy: { operationId: 'op-busy-123' } })).toContain('Another operation');
    expect(reviewProblem({ ...review, stepUpRequired: true })).toContain('step-up');
    expect(reviewProblem({ ...review, mfaRequired: true })).toContain('second factor');
  });

  it('checks the gas limit of the user against the network fee of the review, and stops a fee that is not exact', () => {
    const fee = (value: string) =>
      ({ ...review, fees: { ...review.fees, networkUsd: { status: 'exact', value, observedAt: now } } }) as const;
    expect(limitProblem(fee('5'), 'off')).toBeNull();
    expect(limitProblem(fee('5'), '5')).toBeNull();
    expect(limitProblem(fee('5.01'), '5')).toBe('The network fee of $5.01 is above your limit of $5 (Settings, Gas)');
    const unread = {
      ...review,
      fees: { ...review.fees, networkUsd: { status: 'unavailable', reason: 'not read' } },
    } as const;
    expect(limitProblem(unread, '5')).toContain('not exact');
  });
});
