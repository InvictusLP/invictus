import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { asks, fallbackTo, findingsSchema, ownedFields, readSecurity, toRisk } from './read.ts';

describe('ownedFields', () => {
  it('gives each field to its owner only', () => {
    expect(ownedFields('honeypot', 'ethereum')).toEqual(['honeypot', 'taxes']);
    expect(ownedFields('goplus', 'ethereum')).toEqual(['contract-checks', 'holders', 'top-holders']);
    expect(ownedFields('goplus', 'solana')).toEqual(['honeypot', 'taxes', 'contract-checks', 'holders', 'top-holders']);
    expect(ownedFields('geckoterminal', 'hyperevm')).toEqual(['honeypot', 'holders', 'top-holders']);
  });

  it('is never asked where it owns nothing', () => {
    expect(asks('honeypot', 'solana')).toBe(false);
    expect(asks('geckoterminal', 'ethereum')).toBe(false);
  });
});

describe('fallbackTo', () => {
  it('names the owner a provider follows where it owns nothing', () => {
    expect(fallbackTo('geckoterminal', 'solana')).toBe('goplus');
    expect(fallbackTo('geckoterminal', 'ethereum')).toBe('goplus');
  });

  it('names nobody where the provider is an owner or follows no security provider', () => {
    expect(fallbackTo('geckoterminal', 'hyperevm')).toBeUndefined();
    expect(fallbackTo('goplus', 'ethereum')).toBeUndefined();
    expect(fallbackTo('honeypot', 'solana')).toBeUndefined();
  });
});

describe('toRisk', () => {
  it('blocks on danger, warns on caution, passes clear checks and knows nothing without checks', () => {
    expect(toRisk({ checks: [{ check: 'honeypot', risk: 'danger' }] }).verdict).toBe('blocked');
    expect(
      toRisk({
        checks: [
          { check: 'proxy', risk: 'caution' },
          { check: 'honeypot', risk: 'none' },
        ],
      }).verdict,
    ).toBe('warn');
    expect(toRisk({ checks: [{ check: 'honeypot', risk: 'none' }] }).verdict).toBe('ok');
    expect(toRisk({ checks: [], holders: 5 }).verdict).toBe('unknown');
  });

  it('rounds a tax up to basis points, never down, and leaves an unread tax null', () => {
    expect(toRisk({ checks: [], buyTaxPercent: '5.000000', sellTaxPercent: '0.123456' })).toMatchObject({
      buyTaxBps: 500,
      sellTaxBps: 13,
    });
    expect(toRisk({ checks: [], buyTaxPercent: '0.000000' }).buyTaxBps).toBe(0);
    expect(toRisk({ checks: [] })).toMatchObject({ buyTaxBps: null, sellTaxBps: null });
    expect(toRisk({ checks: [], sellTaxPercent: '100' }).sellTaxBps).toBe(10_000);
  });

  it('writes findings the contract schema accepts', () => {
    const { findings } = toRisk({
      checks: [{ check: 'honeypot', risk: 'none' }],
      holders: 3,
      topHoldersPercent: '99.5',
    });
    expect(findingsSchema.parse(findings)).toEqual(findings);
  });
});

describe('readSecurity', () => {
  it('keeps what GoPlus owns on Ethereum and drops the honeypot verdict and taxes Honeypot.is owns', async () => {
    const deps = fakeDeps({ body: fixture('goplus-token-security-ethereum') });
    const { reading, cost } = await readSecurity(
      deps,
      'goplus',
      'ethereum',
      '0x4dcbe65a09ecf464a970fae8f4ce0aee59f731eb',
    );
    expect(cost).toBe(1);
    if ('unavailable' in reading) throw new Error('expected a value');
    expect(reading.source).toBe('goplus');
    expect(reading.value.buyTaxBps).toBeNull();
    expect(reading.value.findings.checks.some((c) => c.check === 'honeypot')).toBe(false);
    expect(reading.value.findings.holders).toBe(2);
  });

  it("keeps the fields a fallback follows when it reads in the owner's place", async () => {
    const deps = fakeDeps({ body: fixture('geckoterminal-token-info-base') });
    const { reading } = await readSecurity(
      deps,
      'geckoterminal',
      'solana',
      '0xd94408f99e5fab44b65fb30862d46a9596396457',
    );
    if ('unavailable' in reading) throw new Error('expected a value');
    expect(reading.value.findings).toMatchObject({ holders: 134, checks: [{ check: 'honeypot', risk: 'none' }] });
  });

  it('makes no call where the provider owns nothing', async () => {
    const deps = fakeDeps({ body: '{}' });
    expect(await readSecurity(deps, 'honeypot', 'solana', 'x')).toEqual({
      reading: { unavailable: 'provider owns no security field on this chain' },
      cost: 0,
    });
    expect(deps.urls).toEqual([]);
  });

  it('passes an unavailable reading and its cost through', async () => {
    const answered = await readSecurity(fakeDeps({ status: 429 }), 'goplus', 'base', '0xa');
    expect(answered).toEqual({ reading: { unavailable: 'rate limited' }, cost: 1 });
  });
});
