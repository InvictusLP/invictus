import { claimPageSchema, claimSchema, rewardsSchema } from '@invictus/contracts';
import type { ChainSlug } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { PAYOUT_CHAIN } from './handlers/rewards.ts';
import { createMockRuntime } from './runtime.ts';

const start = () => createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const claim = (runtime: ReturnType<typeof start>, chain: ChainSlug = PAYOUT_CHAIN, idempotencyKey = 'claim-1') =>
  runtime.request('/v1/me/rewards/claims', { method: 'POST', body: { chain }, idempotencyKey });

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
    expect(claim(runtime, 'base').status).toBe(409);
    expect(claim(runtime).status).toBe(201);
    expect(claim(runtime, PAYOUT_CHAIN, 'claim-2').status).toBe(409);
  });

  it('replays the original successful response without creating another claim', () => {
    const runtime = start();
    const answer = claim(runtime);
    expect(answer.status).toBe(201);
    const replay = runtime.request(
      '/v1/me/rewards/claims',
      { method: 'POST', body: { chain: PAYOUT_CHAIN }, idempotencyKey: 'claim-1' },
      BUILD_EPOCH + 60,
    );
    expect(replay).toEqual(answer);
    const page = claimPageSchema.parse(runtime.request('/v1/me/rewards/claims').body);
    expect(page.rows.filter((row) => row.id.startsWith('claim-new-'))).toHaveLength(1);
    expect(rewardsSchema.parse(runtime.request('/v1/me/rewards').body).claimable).toEqual({
      cashbackUsd: '0.00',
      referralUsd: '0.00',
    });
    expect(claim(start()).status).toBe(201);
  });

  it('keeps validation for new keys and does not cache a failed request', () => {
    const runtime = start();
    expect(
      runtime.request('/v1/me/rewards/claims', { method: 'POST', body: {}, idempotencyKey: 'claim-1' }).status,
    ).toBe(400);
    expect(claim(runtime, 'base').status).toBe(409);
    expect(claim(runtime).status).toBe(201);
    expect(
      runtime.request('/v1/me/rewards/claims', { method: 'POST', body: {}, idempotencyKey: 'claim-2' }).status,
    ).toBe(400);
  });

  it('preserves claim behavior without an idempotency key', () => {
    const runtime = start();
    const request = { method: 'POST', body: { chain: PAYOUT_CHAIN } };
    expect(runtime.request('/v1/me/rewards/claims', request).status).toBe(201);
    expect(runtime.request('/v1/me/rewards/claims', request).status).toBe(409);
  });

  it('records every past claim on Solana', () => {
    const page = claimPageSchema.parse(start().request('/v1/me/rewards/claims').body);
    for (const row of page.rows) expect(row.chain).toBe(PAYOUT_CHAIN);
  });
});
