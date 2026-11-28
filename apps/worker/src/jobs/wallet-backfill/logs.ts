import type { RawLog } from '@invictus/chains';
import { uniswap } from '@invictus/protocols';
import type { ManagerLog } from './holdings.ts';

const text = (value: unknown): string => String(value);

/**
 * The position manager logs of `raw`, decoded and checked once at the boundary, ascending by block and log index with
 * a log read twice kept once. A removed log, or one the manager's ABI does not decode, throws: the job is retried
 * rather than a history written from a log that may not hold. O(n log n).
 */
export function decodeManagerLogs(raw: readonly RawLog[]): ManagerLog[] {
  const found = new Map<string, ManagerLog>();
  for (const log of raw) {
    if (log.removed) throw new Error('a removed log reached the backfill');
    const decoded = uniswap.v3.decode.positionManager({ topics: log.topics, data: log.data });
    if (!decoded.ok) throw new Error(`a position manager log does not decode: ${decoded.error.message}`);
    const at = {
      block: BigInt(log.blockNumber),
      logIndex: Number(BigInt(log.logIndex)),
      txHash: log.transactionHash,
    };
    const { args } = decoded;
    const tokenId = BigInt(text(args.tokenId));
    const entry = ((): ManagerLog => {
      switch (decoded.eventName) {
        case 'Transfer':
          return { ...at, event: 'Transfer', from: text(args.from), to: text(args.to), tokenId };
        case 'IncreaseLiquidity':
        case 'DecreaseLiquidity':
          return {
            ...at,
            event: decoded.eventName,
            tokenId,
            amount0: BigInt(text(args.amount0)),
            amount1: BigInt(text(args.amount1)),
          };
        case 'Collect':
          return {
            ...at,
            event: 'Collect',
            tokenId,
            recipient: text(args.recipient),
            amount0: BigInt(text(args.amount0)),
            amount1: BigInt(text(args.amount1)),
          };
        default:
          throw new Error(`an unexpected position manager event: ${decoded.eventName}`);
      }
    })();
    found.set(`${at.block}:${at.logIndex}`, entry);
  }
  return [...found.values()].sort((a, b) =>
    a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1,
  );
}
