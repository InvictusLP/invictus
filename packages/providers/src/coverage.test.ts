import {
  exchangeRatesSchema,
  poolStatsSchema,
  poolSummaryObject,
  tokenPageSchema,
  tokenSecuritySchema,
} from '@invictus/contracts';
import { CHAIN_SLUGS } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { ALLOCATION, sourcesFor } from './allocation.ts';
import { CATALOGUE, FIELD_IDS } from './catalogue.ts';

const shapes: Record<string, Record<string, unknown> | undefined> = {
  tokenSecurity: tokenSecuritySchema.shape,
  poolStats: poolStatsSchema.shape,
  tokenPage: tokenPageSchema.shape,
  poolSummary: poolSummaryObject.shape,
  exchangeRates: exchangeRatesSchema.shape,
};

describe('catalogue coverage', () => {
  it('gives every field an owner or a stated reason on all seven chains', () => {
    expect(CHAIN_SLUGS).toHaveLength(7);
    expect(Object.keys(ALLOCATION).sort()).toEqual([...FIELD_IDS].sort());
    for (const field of FIELD_IDS) {
      expect(Object.keys(ALLOCATION[field]).sort(), field).toEqual([...CHAIN_SLUGS].sort());
      for (const chain of CHAIN_SLUGS) {
        const rule = ALLOCATION[field][chain];
        if ('none' in rule) expect(rule.none.length, `${field} on ${chain}`).toBeGreaterThan(10);
        else expect(rule.order.length, `${field} on ${chain}`).toBeGreaterThan(0);
      }
    }
  });

  it('asks one source per item: a source appears once in an order', () => {
    for (const field of FIELD_IDS)
      for (const chain of CHAIN_SLUGS) {
        const rule = ALLOCATION[field][chain];
        if ('order' in rule) expect(new Set(rule.order).size, `${field} on ${chain}`).toBe(rule.order.length);
      }
  });

  it('points every field at a field of the contract that exists', () => {
    for (const field of FIELD_IDS) {
      const [schema = '', key] = CATALOGUE[field].contract.split('.');
      if (schema === 'candle') continue; // a union: the candle as a whole
      expect(shapes[schema], `${field}: ${schema}`).toBeDefined();
      if (key !== undefined) expect(Object.keys(shapes[schema] ?? {}), `${field}: ${key}`).toContain(key);
    }
  });
});

describe('sourcesFor', () => {
  it('names the owner first, then the fallbacks', () => {
    expect(sourcesFor('honeypot', 'base')).toEqual(['honeypot-is', 'goplus']);
    expect(sourcesFor('traders', 'bsc')).toEqual(['codex', 'geckoterminal']);
    expect(sourcesFor('traders', 'ethereum')).toEqual(['chain', 'codex']);
  });

  it('falls to the next source while Mobula is disabled, and to nobody when none is left', () => {
    expect(sourcesFor('contract-checks', 'hyperevm')).toEqual(['chain']);
    expect(sourcesFor('contract-checks', 'hyperevm', [])).toEqual(['mobula', 'chain']);
    expect(sourcesFor('honeypot', 'hyperevm')).toEqual(['geckoterminal']);
  });

  it('leaves the Solana security extras unread while RugCheck is off', () => {
    expect(sourcesFor('security-extras', 'solana')).toEqual([]);
    expect(sourcesFor('security-extras', 'solana', [])).toEqual(['rugcheck']);
  });

  it('never asks a provider on a chain it does not serve', () => {
    expect(sourcesFor('honeypot', 'robinhood')).not.toContain('honeypot-is');
    expect(sourcesFor('security-extras', 'base')).toEqual([]);
    for (const chain of CHAIN_SLUGS) if (chain !== 'solana') expect(sourcesFor('solana-price', chain)).toEqual([]);
  });
});
