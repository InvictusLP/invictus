import type { PositionEvent } from './ledger.ts';

const ZERO = '0x0000000000000000000000000000000000000000';

/** A position manager log, decoded and checked once at the boundary; `tokenId` is the position token. */
export type ManagerLog = Readonly<{ block: bigint; logIndex: number; txHash: string }> &
  (
    | { event: 'Transfer'; from: string; to: string; tokenId: bigint }
    | { event: 'IncreaseLiquidity' | 'DecreaseLiquidity'; tokenId: bigint; amount0: bigint; amount1: bigint }
    | { event: 'Collect'; tokenId: bigint; recipient: string; amount0: bigint; amount1: bigint }
  );

/** One stretch of a wallet holding one position token: from receiving it to sending it on, or still held. */
export type Holding = {
  readonly tokenId: bigint;
  /** The wallet minted the position, so its first deposit opens it. */
  readonly openedHere: boolean;
  readonly from: Readonly<{ block: bigint; logIndex: number }>;
  /** Where the wallet sent the token on; undefined while it still holds it. */
  to: Readonly<{ block: bigint; logIndex: number }> | undefined;
  /** The position's events while the wallet held it. */
  readonly events: PositionEvent[];
};

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The holdings of one wallet from the manager's logs of the position tokens it ever touched, `logs` ascending by
 * block and log index (anything else throws). Only what happens while the wallet owns the token is its own: a log
 * before it received the token or after it sent it on is skipped. A token received again opens a new holding.
 * O(logs).
 */
export function walletHoldings(logs: readonly ManagerLog[], wallet: string): Holding[] {
  const holdings: Holding[] = [];
  const held = new Map<bigint, Holding>();
  let last: ManagerLog | undefined;
  for (const log of logs) {
    if (last && (log.block < last.block || (log.block === last.block && log.logIndex <= last.logIndex))) {
      throw new RangeError('Manager logs must ascend by block and log index');
    }
    last = log;
    const at = { block: log.block, logIndex: log.logIndex };
    const current = held.get(log.tokenId);
    if (log.event === 'Transfer') {
      if (current && same(log.from, wallet)) {
        current.to = at;
        held.delete(log.tokenId);
      }
      if (same(log.to, wallet) && !same(log.from, wallet)) {
        const holding = {
          tokenId: log.tokenId,
          openedHere: same(log.from, ZERO),
          from: at,
          to: undefined,
          events: [],
        };
        held.set(log.tokenId, holding);
        holdings.push(holding);
      }
      continue;
    }
    if (!current) continue;
    const kind =
      log.event === 'IncreaseLiquidity' ? 'increase' : log.event === 'DecreaseLiquidity' ? 'decrease' : 'collect';
    current.events.push({ kind, amount0: log.amount0, amount1: log.amount1, ...at, txHash: log.txHash });
  }
  return holdings;
}
