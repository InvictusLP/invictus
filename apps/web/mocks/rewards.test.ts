import { claimPageSchema, claimSchema, rewardsSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { PAYOUT_CHAIN } from './handlers/rewards.ts';
import { createMockRuntime } from './runtime.ts';

const start = () => createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const claim = (runtime: ReturnType<typeof start>, chain = PAYOUT_CHAIN) =>
  runtime.request('/v1/me/rewards/claims', { method: 'POST', body: { chain }, idempotencyKey: 'claim-1' });

describe('the mock claims, paid on Solana', () => {
  it('claims the whole claimable amount on Solana and shows it on the next reads', () => {
    const runtime = start();
    const answer = claim(runtime);
    expect(answer.status).toBe(201);
    const made = claimSchema.parse(answer.body);
    expect([made.chain, made.state]).toEqual([PAYOUT_CHAIN, 'pending']);
    const page = claimPageSchema.parse(runtime.request('/v1/me/rewards/claims').body);
    expect(page.rows[0]?.id).toBe(made.id);
    const { claimable } = rewardsSchema.parse(runtime.request('/v1/me/rewards').body);
    expect(claimable).toEqual({ cashbackUsd: '0.00', referralUsd: '0.00' });
  });

  it('refuses a payout on another chain, and a second claim with nothing left', () => {
    const runtime = start();
    expect(claim(runtime, 'eip155:8453').status).toBe(409);
    expect(claim(runtime).status).toBe(201);
    expect(claim(runtime).status).toBe(409);
  });

  it('records every past claim on Solana', () => {
    const page = claimPageSchema.parse(start().request('/v1/me/rewards/claims').body);
    for (const row of page.rows) expect(row.chain).toBe(PAYOUT_CHAIN);
  });
});
