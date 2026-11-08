/** One decoded position manager event of a position, in the order the chain emitted it. */
export type PositionEvent = Readonly<{
  kind: 'increase' | 'decrease' | 'collect';
  /** Token amounts as the event states them: paid in, released from liquidity, or sent out. */
  amount0: bigint;
  amount1: bigint;
  block: bigint;
  logIndex: number;
  txHash: string;
}>;

/** What one event moved of one token; negative leaves the position, as the ledger states its amounts. */
export type LedgerMove = Readonly<{
  kind: 'open' | 'add' | 'remove' | 'claim';
  token: 0 | 1;
  amount: bigint;
  block: bigint;
  logIndex: number;
  txHash: string;
}>;

const inOrder = (a: PositionEvent, b: PositionEvent): boolean =>
  a.block < b.block || (a.block === b.block && a.logIndex < b.logIndex);

/**
 * The ledger moves of one position from its events, `events` ascending by block and log index (anything else throws).
 * A deposit is an `increase` (`open` for the first when `openedHere`, else `add`); liquidity released by a `decrease` is a
 * `remove`. A `collect` sends out what the position owes: the principal released by earlier decreases and not yet
 * collected is taken first, and the rest is the fee, a `claim` valued when collected. Where one collect takes part of
 * the principal and part of the fees at once, the split is by that order, since the manager does not say which is which;
 * the total collected is exact either way. A zero amount moves nothing and writes no move. O(events).
 */
export function ledgerMoves(events: readonly PositionEvent[], openedHere: boolean): LedgerMove[] {
  const moves: LedgerMove[] = [];
  const owed: [bigint, bigint] = [0n, 0n];
  let opened = !openedHere;
  events.forEach((event, i) => {
    const before = events[i - 1];
    if (before && !inOrder(before, event)) throw new RangeError('Position events must ascend by block and log index');
    if (event.amount0 < 0n || event.amount1 < 0n) throw new RangeError('A position event amount is not negative');
    const at = { block: event.block, logIndex: event.logIndex, txHash: event.txHash };
    const amounts = [event.amount0, event.amount1] as const;
    for (const token of [0, 1] as const) {
      const amount = amounts[token];
      if (event.kind === 'increase') {
        if (amount > 0n) moves.push({ kind: opened ? 'add' : 'open', token, amount, ...at });
      } else if (event.kind === 'decrease') {
        owed[token] += amount;
        if (amount > 0n) moves.push({ kind: 'remove', token, amount: -amount, ...at });
      } else {
        const principal = amount < owed[token] ? amount : owed[token];
        owed[token] -= principal;
        if (amount > principal) moves.push({ kind: 'claim', token, amount: principal - amount, ...at });
      }
    }
    if (event.kind === 'increase' && (event.amount0 > 0n || event.amount1 > 0n)) opened = true;
  });
  return moves;
}
