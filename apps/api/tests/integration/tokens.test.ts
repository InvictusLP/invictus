import { tokenListSchema, tokenPageSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { base58 } from '@invictus/protocols';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog } from '../fakes/services.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    settings: () => ({
      ...defaultSettings,
      'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
    }),
    kind: 'public',
    services: { pool: reader, redis, ping: async () => true } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
  });
  await owner.query(`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
      VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true),
             (2, 'eip155:1', 'ethereum', 'evm', 'Ethereum', 1, 64, 20000, true),
             (3, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'solana', 'svm', 'Solana', 1, 64, 20000, true);
    INSERT INTO asset.groups (slug, name, class) VALUES ('usdc', 'USD Coin', 'stable');
    INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name, trust_tier, group_id) VALUES
      (1, 'evm', 'native', NULL, 18, 'ETH', 'Ether', 'trusted', NULL),
      (1, 'evm', 'erc20', decode(repeat('aa', 20), 'hex'), 6, 'USDC', 'USD Coin', 'trusted', 1),
      (1, 'evm', 'erc20', decode(repeat('bb', 20), 'hex'), 18, 'ZED', 'Zed 100%', 'trusted', NULL),
      (1, 'evm', 'erc20', decode(repeat('cc', 20), 'hex'), 18, 'SCAM', 'Scam Coin', 'unknown', NULL),
      (1, 'evm', 'erc20', decode(repeat('ee', 20), 'hex'), NULL, 'AAA', 'No decimals', 'trusted', NULL),
      (2, 'evm', 'erc20', decode(repeat('dd', 20), 'hex'), 18, 'OTHER', 'Other chain', 'trusted', NULL),
      (3, 'svm', 'spl', decode(repeat('ab', 32), 'hex'), 6, 'SOLTOK', 'Sol token', 'trusted', NULL),
      (1, 'evm', 'erc20', decode(repeat('ff', 20), 'hex'), 18, 'ODD', 'Odd figures', 'unknown', NULL);
    INSERT INTO asset.prices (token_id, price_usd, state, observed_at) VALUES
      (1, 3500.5, 'exact', now()), (2, 1, 'exact', now());
    INSERT INTO asset.risks (token_id, source, verdict, buy_tax_bps, sell_tax_bps, findings, checked_at) VALUES
      (3, 'goplus', 'warn', 150, NULL,
        '{"checks":[{"check":"honeypot","risk":"none"},{"check":"mintable","risk":"caution"}],"holders":120,"topHoldersPercent":"45.5"}',
        now()),
      (3, 'honeypot', 'blocked', NULL, NULL, '{"checks":[{"check":"mintable","risk":"danger"}]}', now() - interval '30 days'),
      (4, 'goplus', 'unknown', NULL, NULL, '{"checks":[],"unavailable":"no answer"}', now()),
      (4, 'mystery', 'ok', NULL, NULL, '{"checks":[{"check":"honeypot","risk":"none"}]}', now()),
      (8, 'goplus', 'ok', NULL, NULL,
        '{"checks":[{"check":"honeypot","risk":"none"}],"holders":3,"topHoldersPercent":"45.5%"}', now());
  `);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

const list = async (query: string) => (await app.inject(`/v1/tokens?chain=base${query}`)).json();
const symbols = (body: { tokens: { symbol: string }[] }) => body.tokens.map((token) => token.symbol);

describe('listTokens', () => {
  it.each(['eip155:8453', 'optimism', 'BASE'])('is a 400 for the chain %s, which is no slug', async (chain) => {
    expect((await app.inject(`/v1/tokens?chain=${chain}`)).statusCode).toBe(400);
  });

  it('lists the trusted registry of one chain: native first, then stables, then the rest', async () => {
    const res = await app.inject('/v1/tokens?chain=base');
    expect(tokenListSchema.safeParse(res.json()).success).toBe(true);
    const body = res.json();
    expect(symbols(body)).toEqual(['ETH', 'USDC', 'ZED']);
    expect(body.tokens.map((token: { tier: string }) => token.tier)).toEqual(['native', 'stable', 'trusted']);
    expect(body.tokens[0]).toMatchObject({ address: null, priceUsd: { status: 'exact', value: '3500.5' } });
    expect(body.tokens[1].address).toBe(`0x${'aa'.repeat(20)}`);
  });

  it('answers a token with no price unavailable with a reason, never zero', async () => {
    const zed = (await list('')).tokens.find((token: { symbol: string }) => token.symbol === 'ZED');
    expect(zed.priceUsd).toEqual({ status: 'unavailable', reason: 'no price yet' });
  });

  it('finds by symbol, by name and by address prefix, taking wildcards literally', async () => {
    expect(symbols(await list('&q=usd'))).toEqual(['USDC']);
    expect(symbols(await list('&q=coin'))).toEqual(['USDC']);
    expect(symbols(await list(`&q=0x${'bb'.repeat(3)}`))).toEqual(['ZED']);
    expect(symbols(await list('&q=100%25'))).toEqual(['ZED']);
    expect(symbols(await list('&q=%25'))).toEqual(['ZED']);
    expect(symbols(await list('&q=_'))).toEqual([]);
  });

  it('honours the limit, and a token without decimals takes no slot', async () => {
    expect(symbols(await list('&limit=2'))).toEqual(['ETH', 'USDC']);
    expect(symbols(await list('&limit=3'))).toEqual(['ETH', 'USDC', 'ZED']);
  });

  it('finds a Solana token by the account a user pastes', async () => {
    const account = base58(Buffer.from('ab'.repeat(32), 'hex'));
    const body = (await app.inject(`/v1/tokens?chain=solana&q=${account}`)).json();
    expect(symbols(body)).toEqual(['SOLTOK']);
    expect(body.tokens[0].address).toBe(account);
  });
});

const token = async (address: string, chain = 'base') => app.inject(`/v1/tokens/${chain}/${address}`);

describe('getToken', () => {
  it('answers a registry token with its price and what its checkers said, each check with its source', async () => {
    const res = await token(`0x${'bb'.repeat(20)}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(tokenPageSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      token: { chain: 'base', address: `0x${'bb'.repeat(20)}`, symbol: 'ZED', decimals: 18 },
      tier: 'trusted',
      priceUsd: { status: 'unavailable', reason: 'no price yet' },
      description: null,
      links: null,
      launchpad: null,
    });
    // The honeypot reading is 30 days old, past the bound: the figure is as old as its oldest reading, so it is stale.
    expect(body.security).toMatchObject({ status: 'stale' });
    expect(body.security.value.checks).toEqual([
      { check: 'honeypot', risk: 'none', source: 'goplus' },
      // Two checkers answered `mintable`: the worse risk stands, with the source that gave it.
      { check: 'mintable', risk: 'danger', source: 'honeypot' },
    ]);
    expect(body.security.value).toMatchObject({
      buyTaxPercent: { source: 'goplus', value: { status: 'exact', value: '1.50' } },
      sellTaxPercent: { source: null, value: { status: 'unavailable', reason: 'unread' } },
      holders: { source: 'goplus', value: 120 },
      topHoldersPercent: { source: 'goplus', value: '45.5' },
      lockedLiquidityPercent: null,
    });
  });

  it('says tier null off the registry, and security unavailable with a reason where nothing was read', async () => {
    const scam = (await token(`0x${'cc'.repeat(20)}`)).json();
    expect(scam.tier).toBeNull();
    // A checker that has no answer, or whose source is not known, is not an answer: its reason is given.
    expect(scam.security).toEqual({ status: 'unavailable', reason: 'no answer' });
    const usdc = (await token(`0x${'aa'.repeat(20)}`)).json();
    expect(usdc).toMatchObject({
      tier: 'stable',
      priceUsd: { status: 'exact', value: '1' },
      security: { status: 'unavailable', reason: 'no security checker has answered yet' },
    });
  });

  it("skips a holder percentage that is not a decimal and keeps its row's checks", async () => {
    const odd = (await token(`0x${'ff'.repeat(20)}`)).json();
    expect(tokenPageSchema.safeParse(odd).success).toBe(true);
    expect(odd.security.status).toBe('exact');
    expect(odd.security.value).toMatchObject({
      checks: [{ check: 'honeypot', risk: 'none', source: 'goplus' }],
      holders: { source: 'goplus', value: 3 },
      topHoldersPercent: null,
    });
  });

  it('finds a Solana token by its account', async () => {
    const account = base58(Buffer.from('ab'.repeat(32), 'hex'));
    const res = await token(account, 'solana');
    expect(tokenPageSchema.safeParse(res.json()).success).toBe(true);
    expect(res.json().token.symbol).toBe('SOLTOK');
  });

  it.each([
    ['an address no table holds', `0x${'99'.repeat(20)}`, 'base'],
    ["the other chain's token", `0x${'dd'.repeat(20)}`, 'base'],
    ['a token without decimals', `0x${'ee'.repeat(20)}`, 'base'],
    ['text that is no address', 'not-an-address', 'base'],
    ['an EVM address on Solana', `0x${'bb'.repeat(20)}`, 'solana'],
  ])('is a 404 for %s', async (_, address, chain) => {
    expect((await token(address, chain)).statusCode).toBe(404);
  });
});
