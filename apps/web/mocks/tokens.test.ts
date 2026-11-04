import { problemSchema, swapQuoteSchema, tokenPageSchema } from '@invictus/contracts';
import type { ChainSlug } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import type { PoolDefinition } from './data/pools.ts';
import { lookupToken } from './handlers/tokens.ts';
import { createMockRuntime } from './runtime.ts';

// A token off the verified registry: it can be looked up and quoted, marked unverified, and is
// swapped only when the request acknowledges it and its security is clear.
const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const pool = runtime.market.find((entry) => entry.identity.chain !== 'solana');
if (!pool?.base.address) throw new Error('the mock market has no EVM pool with a base token address');
const { chain, protocol, variant, deployment, poolKey } = pool.identity;
const poolPath = `/v1/pools/${[chain, protocol, variant, deployment, poolKey.value].join('/')}`;
const listed = pool.base.address;
const unlisted = `0x${'7'.repeat(40)}`;
const honeypot = `0x${'7'.repeat(36)}dead`;
const unread = `0x${'7'.repeat(36)}0000`;

const lookup = (address: string) => runtime.request(`/v1/tokens/${chain}/${address}`);
const swap = (pay: string, acknowledgedUnverified?: string[]) =>
  runtime.request(
    '/v1/operations',
    {
      method: 'POST',
      body: {
        kind: 'swap',
        pool: pool.identity,
        wallet: `evm:0x${'4'.repeat(40)}`,
        sell: 'quote',
        pay,
        receive: 'native',
        amount: '1000000',
        slippage: 'auto',
        speed: 'standard',
        ...(acknowledgedUnverified ? { acknowledgedUnverified } : {}),
      },
      idempotencyKey: `op-unverified-${pay.slice(-6)}-${acknowledgedUnverified?.length ?? 0}`,
    },
    BUILD_EPOCH,
  );
const codeOf = (body: unknown) => problemSchema.parse(body).code;

describe('a token by its address', () => {
  it('is verified with its tier on the registry, unverified off it, and 404 when the address is not one', () => {
    expect(tokenPageSchema.parse(lookup(listed).body).tier).not.toBeNull();
    const found = tokenPageSchema.parse(lookup(unlisted).body);
    expect(found.tier).toBeNull();
    expect(found.token.logo).toBeNull();
    expect(lookup('not-an-address').status).toBe(404);
  });

  it.each(['%', '%GG', '%E0%A4', '%FF'])('answers malformed path encoding %s with a problem', (bad) => {
    for (const path of [`/v1/tokens/${bad}/${listed}`, `/v1/tokens/${chain}/${bad}`]) {
      const answer = runtime.request(path);
      expect(answer.status).toBe(400);
      expect(codeOf(answer.body)).toBe('bad_request');
    }
  });

  it('preserves lookups of successfully decoded path parameters', () => {
    const encoded = runtime.request(`/v1/tokens/${encodeURIComponent(chain)}/%30${listed.slice(1)}`);
    expect(encoded).toEqual(lookup(listed));
    const missing = runtime.request(`/v1/tokens/${encodeURIComponent(chain)}/not%2Dan%2Daddress`);
    expect(missing.status).toBe(404);
    expect(codeOf(missing.body)).toBe('not_found');
  });

  it('is quoted, marked unverified on the side it is on', () => {
    const quote = (pay: string, receive: string, amount: string) =>
      swapQuoteSchema.parse(
        runtime.request(`${poolPath}/swap-quote?pay=${pay}&receive=${receive}&amount=${amount}`).body,
      );
    const oneEther = `1${'0'.repeat(18)}`;
    expect(quote('native', listed, oneEther).unverified).toEqual([]);
    expect(quote('native', unlisted, oneEther).unverified).toEqual(['receives']);
    // A thousand of the unlisted token, at its fixture price of a cent.
    expect(quote(unlisted, 'native', `1${'0'.repeat(21)}`).unverified).toEqual(['pays']);
  });

  it('is swapped only when acknowledged, and never with a danger or an unread security check', () => {
    expect(swap(unlisted).status).toBe(422);
    expect(codeOf(swap(unlisted).body)).toBe('unverified_token');
    expect(swap(unlisted, [unlisted.toUpperCase().replace('0X', '0x')]).status).toBe(202);
    for (const blocked of [honeypot, unread]) {
      const answer = swap(blocked, [blocked]);
      expect(answer.status).toBe(422);
      expect(codeOf(answer.body)).toBe('blocked');
    }
    expect(swap(listed).status).toBe(202);
  });
});

describe('registry address aliases', () => {
  const makePool = (chain: ChainSlug, symbol: string, digit: string, tvlCents = 100n): PoolDefinition => ({
    ...pool,
    identity: { ...pool.identity, chain },
    base: { ...pool.base, chain, symbol, address: `0x${digit.repeat(40)}` },
    quote: { ...pool.quote, chain, symbol: 'USDC', address: `0x${'1'.repeat(40)}` },
    tvlCents,
  });
  const canonical = makePool('ethereum', 'TEST', 'a', 200n);
  const alternate = makePool('ethereum', 'TEST', 'b');
  const wrapped = makePool('ethereum', 'WETH', 'c');
  const foreign = makePool('base', 'TEST', 'd');
  const foreignWrapped = makePool('base', 'WETH', 'e');
  const market = [foreign, foreignWrapped, canonical, alternate, wrapped];
  const find = (address: string) => lookupToken(market, 'ethereum', address, BUILD_EPOCH);

  it('does not verify an address from another chain by symbol or as the native coin', () => {
    for (const entry of [foreign, foreignWrapped]) {
      const found = find(entry.base.address ?? '');
      expect(found?.tier).toBeNull();
      expect(found?.token).toMatchObject({ chain: 'ethereum', address: entry.base.address, symbol: 'UNLISTED' });
    }
  });

  it('keeps direct, alternate-pool and wrapped-native lookups on the registry chain', () => {
    expect(find(`0x${'A'.repeat(40)}`)?.token).toEqual(canonical.base);
    expect(find(alternate.base.address ?? '')?.token).toEqual(canonical.base);
    expect(find(wrapped.base.address ?? '')?.token).toMatchObject({ chain: 'ethereum', symbol: 'ETH', address: null });
    expect(find('native')?.token).toEqual(find(wrapped.base.address ?? '')?.token);
  });

  it('skips foreign address collisions before resolving an alias on the registry chain', () => {
    const collision = { ...foreignWrapped, base: { ...foreignWrapped.base, address: alternate.base.address } };
    expect(lookupToken([collision, ...market], 'ethereum', alternate.base.address ?? '', BUILD_EPOCH)?.token).toEqual(
      canonical.base,
    );
  });
});
