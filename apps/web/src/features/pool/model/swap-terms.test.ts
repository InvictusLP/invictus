import type { Measured } from '@invictus/schemas';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { poolPath } from './listed';
import { type ReadSwapQuote, readSwapQuoteSchema, swapNeedsReview } from './swap-terms';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market[0];
if (!first) throw new Error('The mock market is empty');
const amount = (10n * 10n ** BigInt(first.quote.decimals)).toString();
const body = runtime.request(`${poolPath(first.identity)}/swap-quote?sell=quote&amount=${amount}`)
  .body as ReadSwapQuote;
const read = (value: unknown) => {
  const answer = readSwapQuoteSchema.safeParse(value);
  if (!answer.success) throw new Error('not a swap quote');
  return answer.data;
};
const exact = (value: string): Measured<string> => ({ status: 'exact', value, observedAt: BUILD_EPOCH });
const shown: ReadSwapQuote = {
  ...read(body),
  route: { ...body.route, compared: body.route.compared.map((offer) => ({ ...offer, receives: '1000' })) },
  pays: { ...body.pays, valueUsd: exact('10') },
  receives: { ...body.receives, units: '1000', valueUsd: exact('9.9') },
  minimum: '990',
  priceImpactPercent: exact('0.5'),
  slippagePercent: '1',
  fees: { ...body.fees, networkUsd: exact('0.1'), swapFeePercent: '0.3', swapFeeUsd: exact('0.03') },
  warnings: ['Old warning'],
  unverified: ['pays'],
};
const { fees, pays, receives, route } = shown;
const unknown: Measured<string> = { status: 'unavailable', reason: 'not read' };
const stale: Measured<string> = { status: 'stale', value: '0.01', observedAt: BUILD_EPOCH };

describe('a swap quote that changed before it was sent', () => {
  it.each<[string, Partial<ReadSwapQuote>]>([
    ['nothing changed', {}],
    ['only the times changed', { asOf: shown.asOf + 9, expiresAt: shown.expiresAt + 9 }],
    [
      'more is received',
      { receives: { ...receives, units: '1001', valueUsd: exact('9.91') }, minimum: '991', price: '2' },
    ],
    [
      'the fees fell',
      { fees: { ...fees, networkUsd: exact('0.09'), swapFeePercent: '0.2', swapFeeUsd: exact('0.02') } },
    ],
    ['the impact and slippage fell', { priceImpactPercent: exact('0.40'), slippagePercent: '0.5' }],
    ['a warning and an unverified mark went', { warnings: [], unverified: [] }],
    ['the saving fell', { savedUsd: exact('0') }],
  ])('is sent when %s', (_, change) => {
    expect(swapNeedsReview(shown, { ...shown, ...change })).toBe(false);
  });

  it.each<[string, Partial<ReadSwapQuote>]>([
    ['another amount is paid', { pays: { ...pays, units: `${pays.units}0` } }],
    ['the paid worth rose', { pays: { ...pays, valueUsd: exact('10.01') } }],
    ['less is received', { receives: { ...receives, units: '999' } }],
    ['the received worth fell', { receives: { ...receives, valueUsd: exact('9.89') } }],
    ['less is guaranteed', { minimum: '989' }],
    ['the impact rose', { priceImpactPercent: exact('0.51') }],
    ['the slippage rose', { slippagePercent: '1.01' }],
    ['the network fee rose', { fees: { ...fees, networkUsd: exact('0.1001') } }],
    ['the fee rate rose', { fees: { ...fees, swapFeePercent: '0.31' } }],
    ['the swap fee rose', { fees: { ...fees, swapFeeUsd: exact('0.031') } }],
    ['the fee is taken in another token', { fees: { ...fees, swapFeeSymbol: 'OTHER' } }],
    ['a warning came', { warnings: ['Old warning', 'New warning'] }],
    ['a warning reads differently', { warnings: ['Old warning.'] }],
    ['a token became unverified', { unverified: ['pays', 'receives'] }],
    ['another token is received', { receives: { ...receives, token: { ...receives.token, symbol: 'OTHER' } } }],
    ['the route changed', { route: { ...route, hops: [...route.hops, ...route.hops] } }],
    [
      'more is received but the fee rose',
      { receives: { ...receives, units: '1001' }, fees: { ...fees, networkUsd: exact('0.2') } },
    ],
    ['more is received but less is guaranteed', { receives: { ...receives, units: '1001' }, minimum: '989' }],
    ['a figure went missing', { fees: { ...fees, networkUsd: unknown } }],
    ['a figure is only stale', { fees: { ...fees, networkUsd: stale } }],
    ['the saving is unknown', { savedUsd: unknown }],
    ['a field came', { taxes: '1' } as Partial<ReadSwapQuote>],
    ['a field is not recognised', { unrecognised: true }],
  ])('is reviewed when %s', (_, change) => {
    expect(swapNeedsReview(shown, { ...shown, ...change })).toBe(true);
  });

  it('is reviewed when a figure is unknown in both quotes', () => {
    const missing = {
      ...shown,
      route: { ...route, compared: route.compared.map((offer) => ({ ...offer, receives: null })) },
    };
    expect(swapNeedsReview(missing, shown)).toBe(true);
    expect(swapNeedsReview(missing, missing)).toBe(true);
    const both = { ...shown, fees: { ...fees, networkUsd: unknown } };
    expect(swapNeedsReview(both, both)).toBe(true);
    const odd = { ...shown, unrecognised: true };
    expect(swapNeedsReview(odd, shown)).toBe(true);
  });

  it('compares amounts and dollars past the exact range of a number', () => {
    const large = {
      ...shown,
      minimum: '9007199254740993',
      fees: { ...fees, networkUsd: exact('0.10000000000000000001') },
    };
    expect(swapNeedsReview(large, large)).toBe(false);
    expect(swapNeedsReview(large, { ...large, minimum: '9007199254740992' })).toBe(true);
    expect(swapNeedsReview(shown, { ...shown, fees: large.fees })).toBe(true);
  });
});

describe('the shape of a swap quote', () => {
  it('says when the answer holds a field the contract does not', () => {
    expect(read(body).unrecognised).toBe(false);
    expect(read({ ...body, taxes: '1' }).unrecognised).toBe(true);
    expect(read({ ...body, ['__proto__']: 'extra' }).unrecognised).toBe(true);
    expect(read({ ...body, fees: { ...body.fees, taxUsd: '1' } }).unrecognised).toBe(true);
    expect(read({ ...body, route: { ...body.route, relayer: 'x' } }).unrecognised).toBe(true);
  });

  it('refuses an answer with a field missing', () => {
    const { minimum: _, ...rest } = body;
    expect(readSwapQuoteSchema.safeParse(rest).success).toBe(false);
  });
});
