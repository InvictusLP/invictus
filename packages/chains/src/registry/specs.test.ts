import { chainIdOf, slugOf } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { ethereum } from './ethereum.ts';
import { chainsEnv, endpointsFromEnv, evmChains } from './index.ts';

describe('registry', () => {
  it('has one distinct chain id and slug each', () => {
    expect(new Set(evmChains.map((c) => c.id)).size).toBe(evmChains.length);
    expect(new Set(evmChains.map((c) => c.slug)).size).toBe(evmChains.length);
  });

  it('agrees with the core map of slugs and CAIP-2 ids', () => {
    for (const spec of evmChains) {
      const slug = slugOf(spec.id);
      expect(slug?.toUpperCase()).toBe(spec.slug);
      if (slug) expect(chainIdOf(slug)).toBe(spec.id);
    }
  });

  it('builds endpoints for the tiers that have a URL, named by id', () => {
    const endpoints = endpointsFromEnv(ethereum, {
      RPC_ETHEREUM_PRIMARY: 'https://p.example.test/key',
      RPC_ETHEREUM_FREE: 'https://f.example.test',
    });
    expect(endpoints.map((e) => [e.id, e.tier])).toEqual([
      ['ethereum-primary', 'primary'],
      ['ethereum-free', 'free'],
    ]);
  });

  it('declares each variable as an optional http(s) URL', () => {
    const schema = chainsEnv.RPC_ETHEREUM_PRIMARY;
    expect(schema?.safeParse(undefined).success).toBe(true);
    expect(schema?.safeParse('ftp://x.example.test').success).toBe(false);
  });
});
