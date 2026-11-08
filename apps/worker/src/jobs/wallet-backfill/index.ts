import { type BackfillHolding, type BackfillMove, type DB, writeBackfill } from '@invictus/db';
import { UnrecoverableError } from 'bullmq';
import { type Kysely, sql } from 'kysely';
import type { Handlers } from '../../queues.ts';
import { type Holding, type ManagerLog, walletHoldings } from './holdings.ts';
import { ledgerMoves } from './ledger.ts';

/** A stored position of the manager's token, with the two tokens of its pool. */
type StoredPosition = Readonly<{ positionId: string; token0Id: string; token1Id: string }>;

/** What the job reads of one chain: where the manager's logs and the stored positions are, and the time of a block. */
export type ChainSource = Readonly<{
  chainNo: number;
  /** The manager's logs of every position token the wallet ever held, ascending by block and log index. */
  managerLogs: (wallet: string, signal: AbortSignal) => Promise<readonly ManagerLog[]>;
  /** The stored position of a token; undefined when none is stored yet. */
  position: (tokenId: bigint) => Promise<StoredPosition | undefined>;
  /** When a block was produced, from its header. */
  timeOf: (block: bigint) => Promise<Date>;
}>;

type BackfillReport = Readonly<{
  wallets: number;
  holdings: number;
  moves: number;
  /** Holdings left out because their position is not stored yet; the next run, with the position stored, adds them. */
  unstored: number;
}>;

export type WalletBackfillOptions = Readonly<{
  db: Kysely<DB>;
  /** The chains this process reads; a wallet is read on each. */
  sources: () => Promise<readonly ChainSource[]>;
  onReport: (report: BackfillReport) => void;
}>;

type WalletRow = { id: string; principal_id: string; address: Buffer };

/**
 * The holdings of one wallet on one chain and the moves of each, ready to store. A move has no USD value: the stored
 * `unavailable` says so, and its holding is `partial`, until a price at the block can be vouched for. A holding whose
 * position is not stored is counted, not written. O(logs).
 */
async function chainHistory(
  source: ChainSource,
  address: string,
  signal: AbortSignal,
): Promise<{ holdings: BackfillHolding[]; unstored: number }> {
  const logs = await source.managerLogs(address, signal);
  const holdings: BackfillHolding[] = [];
  let unstored = 0;
  const blocks = new Map<bigint, Promise<Date>>();
  const timeOf = (block: bigint) => {
    const known = blocks.get(block) ?? source.timeOf(block);
    blocks.set(block, known);
    return known;
  };
  for (const holding of walletHoldings(logs, address)) {
    const position = await source.position(holding.tokenId);
    if (!position) {
      unstored += 1;
      continue;
    }
    signal.throwIfAborted();
    holdings.push(await toHolding(holding, position, timeOf));
  }
  return { holdings, unstored };
}

async function toHolding(
  holding: Holding,
  position: StoredPosition,
  timeOf: (block: bigint) => Promise<Date>,
): Promise<BackfillHolding> {
  const moves: BackfillMove[] = [];
  for (const move of ledgerMoves(holding.events, holding.openedHere))
    moves.push({
      kind: move.kind,
      tokenId: move.token === 0 ? position.token0Id : position.token1Id,
      amount: move.amount,
      valueUsd: null,
      valueState: 'unavailable',
      blockNumber: move.block,
      txHash: Buffer.from(move.txHash.slice(2), 'hex'),
      eventIndex: move.logIndex,
      occurredAt: await timeOf(move.block),
    });
  return {
    positionId: position.positionId,
    openedAt: await timeOf(holding.from.block),
    closedAt: holding.to ? await timeOf(holding.to.block) : null,
    partial: moves.length > 0,
    moves,
  };
}

/**
 * The `wallet-backfill` job: a wallet added or imported gets its holdings and ledger from the position manager's logs,
 * on every chain this process reads, once whatever the retries. Each chain is stored in its own transaction by keys
 * that make a repeat write the same rows, so a run that stopped halfway leaves only what the next run completes. A
 * wallet with no history writes nothing. The same address under another account is backfilled for that account too.
 */
export function createWalletBackfill(options: WalletBackfillOptions) {
  const { db } = options;
  const handler: NonNullable<Handlers['wallet-backfill']> = async ({ wallet }, { signal }) => {
    const [vm, address] = wallet.split(':');
    if (vm !== 'evm' || !address || !/^0x[0-9a-fA-F]{40}$/.test(address))
      throw new UnrecoverableError('only an EVM wallet is backfilled here');
    const { rows } = await sql<WalletRow>`
      SELECT id, principal_id, address FROM wallet.wallets
      WHERE vm = 'evm' AND address = ${Buffer.from(address.slice(2), 'hex')} AND removed_at IS NULL`.execute(db);
    const report = { wallets: rows.length, holdings: 0, moves: 0, unstored: 0 };
    if (rows.length === 0) {
      options.onReport(report);
      return;
    }
    for (const source of await options.sources()) {
      const history = await chainHistory(source, address, signal);
      report.unstored += history.unstored;
      for (const row of rows) {
        signal.throwIfAborted();
        const written = await writeBackfill(db, {
          principalId: row.principal_id,
          walletId: row.id,
          chainNo: source.chainNo,
          holdings: history.holdings,
        });
        report.holdings += written.holdings;
        report.moves += written.moves;
      }
    }
    options.onReport(report);
  };
  return { handler };
}
