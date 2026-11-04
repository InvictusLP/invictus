import { ChainError, type Header, type LogsQuery, type RawLog } from '@invictus/chains';
import type { Range } from './plan.ts';

export type LogsReader = (query: LogsQuery) => Promise<RawLog[]>;

export type RangeLogs = Readonly<{
  logs: RawLog[];
  /** Whether an answer was too large and the range was split. */
  halved: boolean;
}>;

/**
 * Every log of the range. An answer the provider refuses as too large (a request fault) is split in two and both
 * halves are read, down to one block; a single block that is refused throws.
 */
export async function readSplit(
  read: LogsReader,
  base: Omit<LogsQuery, 'fromBlock' | 'toBlock'>,
  range: Range,
): Promise<RangeLogs> {
  try {
    return { logs: await read({ ...base, fromBlock: range.from, toBlock: range.to }), halved: false };
  } catch (error) {
    if (!(error instanceof ChainError) || error.kind !== 'request' || range.from === range.to) throw error;
    const mid = range.from + Math.floor((range.to - range.from) / 2);
    const [low, high] = [
      await readSplit(read, base, { from: range.from, to: mid }),
      await readSplit(read, base, { from: mid + 1, to: range.to }),
    ];
    return { logs: [...low.logs, ...high.logs], halved: true };
  }
}

/**
 * Logs a provider cut off at its own head without an error. The blocks after the last block with a log whose bloom may
 * hold a topic are read again by hash, one by one; only an empty answer by hash proves a block empty.
 */
export async function rereadCut(
  read: LogsReader,
  base: Omit<LogsQuery, 'fromBlock' | 'toBlock'>,
  range: Range,
  answered: readonly RawLog[],
  suspects: readonly Header[],
  concurrency: number,
): Promise<RawLog[]> {
  let last = range.from - 1;
  for (const log of answered) last = Math.max(last, Number(BigInt(log.blockNumber)));
  const tail = suspects.filter((header) => header.number > last);
  const found: RawLog[] = [];
  for (let i = 0; i < tail.length; i += concurrency)
    for (const logs of await Promise.all(
      tail
        .slice(i, i + concurrency)
        .map((header) => read({ ...base, fromBlock: header.number, toBlock: header.number, blockHash: header.hash })),
    ))
      found.push(...logs);
  return found;
}
