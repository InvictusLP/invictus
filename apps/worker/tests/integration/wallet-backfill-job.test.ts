import type { Transport } from '@invictus/chains';
import { uniswapPositionLogs } from '@invictus/protocols/tests';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ManagerLog } from '../../src/jobs/wallet-backfill/holdings.ts';
import { type ChainSource, createWalletBackfill } from '../../src/jobs/wallet-backfill/index.ts';
import { managerSources } from '../../src/jobs/wallet-backfill/sources.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const ME = `0x${'04'.repeat(20)}`;
const ZERO = `0x${'00'.repeat(20)}`;
const P = '01900000-0000-7000-8000-00000000000a';
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const at = (block: number, logIndex = 0) => ({ block: BigInt(block), logIndex, txHash: hash(block) });

// One position token minted to the wallet, funded, partly released and collected, then sent on.
const logs: ManagerLog[] = [
  { ...at(10), event: 'Transfer', from: ZERO, to: ME, tokenId: 1n },
  { ...at(11), event: 'IncreaseLiquidity', tokenId: 1n, amount0: 100n, amount1: 50n },
  { ...at(12), event: 'DecreaseLiquidity', tokenId: 1n, amount0: 40n, amount1: 0n },
  { ...at(13), event: 'Collect', tokenId: 1n, recipient: ME, amount0: 45n, amount1: 2n },
  { ...at(14), event: 'Transfer', from: ME, to: `0x${'05'.repeat(20)}`, tokenId: 1n },
  // A token the wallet held whose position is not stored yet.
  { ...at(15), event: 'Transfer', from: ZERO, to: ME, tokenId: 2n },
];

describe('wallet backfill job', () => {
  let stack: Stack;
  const source = (history: readonly ManagerLog[]): ChainSource => ({
    chainNo: 1,
    managerLogs: async () => history,
    position: async (tokenId) => (tokenId === 1n ? { positionId: '1', token0Id: '1', token1Id: '2' } : undefined),
    timeOf: async (block) => new Date(Date.UTC(2026, 0, 1) + Number(block) * 1000),
  });
  const run = async (history: readonly ManagerLog[], wallet = `evm:${ME}`) => {
    const onReport = vi.fn();
    await createWalletBackfill({ db: stack.as('worker'), sources: async () => [source(history)], onReport }).handler(
      { wallet },
      { signal: new AbortController().signal, attempt: 1 },
    );
    return onReport.mock.calls[0]?.[0];
  };
  const count = async (table: string) =>
    Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.raw(table)}`.execute(stack.owner)).rows[0]?.n);

  beforeAll(async () => {
    stack = await openStack();
    await sql
      .raw(`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
        VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
      INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals) VALUES
        (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18), (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18);
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, tick_spacing)
        VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
      INSERT INTO market.positions (position_id, chain_no, variant_id, position_model, pool_id, position_ref, owner,
          status, block_number) OVERRIDING SYSTEM VALUE
        VALUES (1, 1, 1, 'nft', 1, '\\x01', decode(repeat('04', 20), 'hex'), 'open', 1);
      INSERT INTO users.principals (id) VALUES ('${P}');
      INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin)
        VALUES ('${P}', '${P}', 'evm', decode(repeat('04', 20), 'hex'), 'imported', 'imported');`)
      .execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  it('reports zero wallets without initializing sources for an absent wallet', async () => {
    const sources = vi.fn(async () => [source(logs)]);
    const onReport = vi.fn();
    await createWalletBackfill({ db: stack.as('worker'), sources, onReport }).handler(
      { wallet: `evm:${ZERO}` },
      { signal: new AbortController().signal, attempt: 1 },
    );
    expect(sources).not.toHaveBeenCalled();
    expect(onReport).toHaveBeenCalledExactlyOnceWith({ wallets: 0, holdings: 0, moves: 0, unstored: 0 });
  });

  it('validates historical manager logs with their headers on the backfill channel', async () => {
    const recorded = uniswapPositionLogs.find(({ log }) => log.topics.length === 4)?.log;
    if (!recorded) throw new Error('no recorded transfer');
    const block = recorded.blockNumber;
    const transfer = {
      ...recorded,
      blockNumber: `0x${block.toString(16)}`,
      logIndex: `0x${recorded.logIndex.toString(16)}`,
      blockHash: hash(100),
      transactionIndex: '0x0',
    };
    await sql`INSERT INTO dex.contracts (deployment_id, role, vm, address, start_block)
      VALUES (1, 'position_manager', 'evm', ${Buffer.from(transfer.address.slice(2), 'hex')}, ${block})`.execute(
      stack.owner,
    );
    const call = vi.fn<Transport['call']>(async (request) => {
      expect(request.channel).toBe('backfill');
      const filter = request.params[0] as { topics?: (string[] | null)[] };
      const matching = filter.topics?.every(
        (values, index) => !values || values.includes(transfer.topics[index] ?? ''),
      );
      const answer =
        request.method === 'eth_getLogs'
          ? matching
            ? [transfer]
            : []
          : {
              number: request.params[0] === 'latest' ? `0x${(block + 1000).toString(16)}` : transfer.blockNumber,
              hash: transfer.blockHash,
              parentHash: hash(0),
              logsBloom: `0x${'0'.repeat(512)}`,
              timestamp: '0x1',
            };
      request.validate?.(answer);
      return answer;
    });
    const sources = await managerSources({
      db: stack.as('worker'),
      transports: new Map([['eip155:8453', { call } as unknown as Transport]]),
      settings: () => ({ blocks_per_read: 2000, tokens_per_query: 32, header_concurrency: 8 }),
    });
    const source = sources[0];
    if (!source) throw new Error('no manager source');
    await expect(
      source.managerLogs(`0x${recorded.topics[2]?.slice(-40)}`, new AbortController().signal),
    ).resolves.toHaveLength(1);
    expect(
      call.mock.calls
        .filter(([request]) => request.method === 'eth_getBlockByNumber')
        .map(([request]) => request.params[0]),
    ).toEqual(['latest', ...Array(2).fill(transfer.blockNumber)]);
  });

  it('writes nothing for a wallet with no history and finishes', async () => {
    expect(await run([])).toEqual({ wallets: 1, holdings: 0, moves: 0, unstored: 0 });
    expect(await count('portfolio.holdings')).toBe(0);
  });

  it('writes the ledger of a recorded wallet, the same rows when run twice', async () => {
    const first = await run(logs);
    await run(logs);
    expect(first).toEqual({ wallets: 1, holdings: 1, moves: 5, unstored: 1 });
    expect(await count('portfolio.holdings')).toBe(1);
    const { rows } = await sql<{ kind: string; token_id: string; amount: string; value_state: string }>`
      SELECT kind, token_id::text, amount::text, value_state FROM portfolio.ledger ORDER BY block_number, token_id`.execute(
      stack.owner,
    );
    expect(rows).toEqual([
      { kind: 'open', token_id: '1', amount: '100', value_state: 'unavailable' },
      { kind: 'open', token_id: '2', amount: '50', value_state: 'unavailable' },
      { kind: 'remove', token_id: '1', amount: '-40', value_state: 'unavailable' },
      { kind: 'claim', token_id: '1', amount: '-5', value_state: 'unavailable' },
      { kind: 'claim', token_id: '2', amount: '-2', value_state: 'unavailable' },
    ]);
    const holding = await sql<{
      status: string;
      partial: boolean;
    }>`SELECT status, partial FROM portfolio.holdings`.execute(stack.owner);
    expect(holding.rows).toEqual([{ status: 'closed', partial: true }]);
  });

  it('refuses a wallet that is not an EVM address, without a retry', async () => {
    await expect(run([], 'solana:abc')).rejects.toThrow('only an EVM wallet');
  });
});
