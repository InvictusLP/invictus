import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { GuardedFetchError } from '../http/guarded-fetch.ts';
import { goplusSecurity } from './goplus.ts';

const ETHEREUM_CONTRACT = '0x4dcbe65a09ecf464a970fae8f4ce0aee59f731eb';
const SOLANA_MINT = 'DHxM6TfgiWJXLZd5B4UMXoCWQ7nRGfP8teFd3b4wpump';

describe('goplusSecurity', () => {
  it('maps an EVM answer to checks, holders and the top holders as exact percent', async () => {
    const deps = fakeDeps({ body: fixture('goplus-token-security-ethereum') });
    const { reading, cost } = await goplusSecurity(deps, 'ethereum', ETHEREUM_CONTRACT);
    expect(deps.urls).toEqual([
      `https://api.gopluslabs.io/api/v1/token_security/1?contract_addresses=${ETHEREUM_CONTRACT}`,
    ]);
    expect(cost).toBe(1);
    expect(reading).toMatchObject({ source: 'goplus', observedAt: 1_793_000_000 });
    if ('unavailable' in reading) throw new Error('expected a value');
    expect(reading.value.checks).toContainEqual({ check: 'honeypot', risk: 'none' });
    expect(reading.value.checks).toContainEqual({ check: 'open-source', risk: expect.stringMatching(/none|caution/) });
    expect(reading.value.holders).toBe(2);
    expect(reading.value.topHoldersPercent).toBe('99.999999');
    expect(reading.value.buyTaxPercent).toBe('0.000000');
  });

  it('leaves a tax the provider did not read out, never as zero', async () => {
    const deps = fakeDeps({ body: fixture('goplus-token-security-robinhood') });
    const { reading } = await goplusSecurity(deps, 'robinhood', '0xf7feaeaf0d2292b4190be4caab54e28d54c7fb1e');
    expect(reading).not.toHaveProperty('unavailable');
    expect(reading).not.toHaveProperty('value.buyTaxPercent');
    expect(reading).not.toHaveProperty('value.sellTaxPercent');
  });

  it('maps the Solana authorities, with the fee and hook checks present only when the answer carries them', async () => {
    const deps = fakeDeps({ body: fixture('goplus-token-security-solana') });
    const { reading } = await goplusSecurity(deps, 'solana', SOLANA_MINT);
    expect(deps.urls[0]).toBe(
      `https://api.gopluslabs.io/api/v1/solana/token_security?contract_addresses=${SOLANA_MINT}`,
    );
    if ('unavailable' in reading) throw new Error('expected a value');
    expect(reading.value.checks).toEqual(
      expect.arrayContaining([
        { check: 'mintable', risk: 'none' },
        { check: 'freezable', risk: 'none' },
        { check: 'transfer-fee', risk: 'none' },
        { check: 'transfer-hook', risk: 'none' },
      ]),
    );
  });

  it('makes no call for a chain the provider does not cover', async () => {
    const deps = fakeDeps({ body: '{}' });
    const answered = await goplusSecurity(deps, 'hyperevm', ETHEREUM_CONTRACT);
    expect(answered).toEqual({ reading: { unavailable: 'chain not covered by this provider' }, cost: 0 });
    expect(deps.urls).toEqual([]);
  });

  it('is unavailable, with the cost of the call, when the provider has no result for the token', async () => {
    const deps = fakeDeps({ body: fixture('goplus-token-security-hyperevm') });
    const answered = await goplusSecurity(deps, 'base', ETHEREUM_CONTRACT);
    expect(answered).toEqual({ reading: { unavailable: 'token not known to the provider' }, cost: 1 });
  });

  it.each([
    ['rate limit', { status: 429, retryAfterS: 3 }, 'rate limited'],
    ['server error', { status: 500 }, 'status 500'],
    ['not JSON', { body: '<html>' }, 'answer is not JSON'],
    ['wrong shape', { body: '{"code":1}' }, 'answer has an unexpected shape'],
    [
      'flag out of range',
      { body: '{"code":1,"message":"","result":{"0xa":{"is_honeypot":"9"}}}' },
      'answer has an unexpected shape',
    ],
    ['guard refusal', new GuardedFetchError('timeout', 'https://api.gopluslabs.io'), 'refused: timeout'],
  ])('is unavailable with a reason on %s', async (_name, reply, reason) => {
    const { reading } = await goplusSecurity(fakeDeps(reply), 'base', '0xa');
    expect(reading).toEqual({ unavailable: reason });
  });
});
