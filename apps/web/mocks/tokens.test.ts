import { problemSchema, swapQuoteSchema, tokenLookupSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

// A token off the verified registry (owner, 2026-10-28): it can be looked up and quoted, marked unverified, and is
// swapped only when the request acknowledges it and its security is clear.
const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const pool = runtime.market.find((entry) => entry.identity.chain.startsWith('eip155:'));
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
    expect(tokenLookupSchema.parse(lookup(listed).body).tier).not.toBeNull();
    const found = tokenLookupSchema.parse(lookup(unlisted).body);
    expect(found.tier).toBeNull();
    expect(found.token.logo).toBeNull();
    expect(lookup('not-an-address').status).toBe(404);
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
