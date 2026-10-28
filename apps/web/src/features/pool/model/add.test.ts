import { operationRequestSchema, poolDetailSchema, positionListSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config.ts';
import { createMockRuntime } from '../../../../mocks/runtime.ts';
import { addQuery, addRequest } from './add.ts';
import { poolPath } from './listed.ts';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const { positions } = positionListSchema.parse(runtime.request('/v1/me/positions').body);
const position = positions.find((item) => item.rangeLow !== null && item.liquidity.grid === 'ticks');
if (!position) throw new Error('the mock has no ranged tick position');
const detail = poolDetailSchema.parse(runtime.request(poolPath(position.pool.identity)).body);
const settings = { ...DEFAULT_PREFERENCES, zapAutoBalance: true, priority: 'priority' as const };

describe('adding to a position', () => {
  it('asks the pool for a quote of the dollars typed, at the position range, and sends what was quoted', () => {
    const made = addQuery(position, detail, '100', settings);
    if (!('query' in made)) throw new Error(made.problem);
    expect(made.query).toMatchObject({ range: 'custom', balance: 'on', amountBase: '0', speed: 'fast' });
    expect(BigInt(made.query.amountQuote ?? '0')).toBeGreaterThan(0n);
    const answer = runtime.request(`${poolPath(position.pool.identity)}/zap-quote?${new URLSearchParams(made.query)}`);
    expect(answer.status).toBe(200);
    const request = operationRequestSchema.parse(addRequest(position, made.query));
    expect(request).toMatchObject({
      kind: 'add',
      positionId: position.id,
      amountQuote: made.query.amountQuote,
      balance: true,
    });
  });

  it('splits the dollars by the range share when auto-balance is off', () => {
    const made = addQuery(position, detail, '100', { ...settings, zapAutoBalance: false });
    if (!('query' in made)) throw new Error(made.problem);
    expect(made.query.balance).toBe('off');
  });

  it('asks nothing without an amount or exact prices, and says why', () => {
    expect(addQuery(position, detail, '', settings)).toEqual({ problem: 'Type an amount in dollars' });
    const unpriced = { ...detail, quotePriceUsd: { status: 'unavailable', reason: 'not read' } as const };
    expect(addQuery(position, unpriced, '100', settings)).toEqual({
      problem: 'The prices of the pool are not exact now',
    });
  });
});
