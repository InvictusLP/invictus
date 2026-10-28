import { operationRequestSchema, poolDetailSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from '../../../../mocks/config.ts';
import { createMockRuntime } from '../../../../mocks/runtime.ts';
import { depositRequest } from './deposit-preview.ts';
import { poolPath } from './listed.ts';
import { quoteQuery } from './zap.ts';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market[0];
if (!first) throw new Error('the mock market is empty');
const { pool } = poolDetailSchema.parse(runtime.request(poolPath(first.identity)).body);
const wallet = `evm:0x${'4'.repeat(40)}`;
const asked = (full: boolean) =>
  quoteQuery({
    amounts: { base: '', quote: '1.5' },
    decimals: { base: pool.base.decimals, quote: pool.quote.decimals },
    fund: 'tokens',
    balance: true,
    grid: 'ticks',
    low: '0.5',
    high: '2',
    full,
    strategy: 'spot',
    weights: null,
    slippage: 'auto',
    speed: 'fast',
  });

describe('what a deposit sends', () => {
  it('sends what was quoted: the amounts in base units, the range, the slippage and the speed', () => {
    const query = asked(false);
    if (!query) throw new Error('no query');
    const request = operationRequestSchema.parse(depositRequest(pool, wallet, query, true));
    expect(request).toMatchObject({
      kind: 'zap',
      wallet,
      amountBase: '0',
      amountQuote: (15n * 10n ** BigInt(pool.quote.decimals - 1)).toString(),
      range: { mode: 'custom', low: '0.5', high: '2' },
      fund: 'tokens',
      balance: true,
      speed: 'fast',
    });
  });

  it('is a position of the tokens as they are when nothing is swapped, and full range when asked', () => {
    const query = asked(true);
    if (!query) throw new Error('no query');
    const request = operationRequestSchema.parse(depositRequest(pool, wallet, query, false));
    expect(request).toMatchObject({ kind: 'create-position', range: { mode: 'full' } });
    expect(request).not.toHaveProperty('fund');
  });

  it('sends nothing for a query that is not a deposit', () => {
    expect(depositRequest(pool, wallet, { range: 'custom' }, true)).toBeNull();
  });
});
