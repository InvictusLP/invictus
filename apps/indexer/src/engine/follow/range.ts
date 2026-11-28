import { ChainError, type Header, type HeaderRing, type LogsQuery, type RawLog } from '@invictus/chains';
import { createTopicFilter } from './evm/bloom.ts';
import { headersOf } from './evm/headers.ts';
import { type LogsReader, readSplit, rereadCut } from './evm/logs.ts';
import { growSpan, nextRange, type Range, shrinkSpan } from './evm/plan.ts';
import type { FollowSettings } from './settings.ts';

/** What a range follower reads from the chain; `@invictus/chains` supplies it. */
export type ChainReads = Readonly<{
  head: () => Promise<Header>;
  header: (number: number) => Promise<Header>;
  logs: LogsReader;
}>;

export type RangeFollowOptions = Readonly<{
  reads: ChainReads;
  ring: HeaderRing;
  /** The topic0 values of the followed events; no address filter, the sources decide whose a log is. */
  topics: readonly string[];
  maxSpan: number;
  /** The ring size; a range must fit in it. */
  ringSize: number;
  settings: () => FollowSettings;
}>;

/** A range read to its end. `logs` are sorted by block, then log index. */
type Batch = Readonly<{ range: Range; first: Header; tip: Header; logs: RawLog[] }>;

export type RangeFollower = Readonly<{
  /** The next batch after `checkpoint`, or null when the head has not moved past it (plus the margin). */
  next(checkpoint: number): Promise<Batch | null>;
  span(): number;
}>;

const position = (log: RawLog): [number, number] => [Number(BigInt(log.blockNumber)), Number(BigInt(log.logIndex))];

export function createRangeFollower(options: RangeFollowOptions): RangeFollower {
  const { reads, ring, topics, maxSpan, ringSize, settings } = options;
  if (!Number.isSafeInteger(maxSpan) || maxSpan < 1 || maxSpan > ringSize)
    throw new RangeError('maxSpan must be between 1 and the ring size');
  const mayHold = createTopicFilter(topics);
  const base: Omit<LogsQuery, 'fromBlock' | 'toBlock'> = { topics };
  let span = maxSpan;

  return {
    span: () => span,
    async next(checkpoint) {
      const { margin, spanStep, headerConcurrency, rereadConcurrency } = settings();
      const head = await reads.head();
      const range = nextRange({ checkpoint, head: head.number, margin, span });
      if (range === null) return null;
      const headers = await headersOf(range, ring, reads.header, headerConcurrency);
      // Individually valid headers can come from different forks. Prove one ancestry before using their blooms/logs.
      for (let i = 1; i < headers.length; i++) {
        const previous = headers[i - 1] as Header;
        const current = headers[i] as Header;
        if (current.parentHash.toLowerCase() !== previous.hash.toLowerCase()) {
          ring.forgetFrom(range.from);
          throw new ChainError('invalid', 'range headers do not form one chain');
        }
      }
      const hits = headers.filter((header) => mayHold(header.logsBloom));
      const [first, tip] = [headers[0] as Header, headers[headers.length - 1] as Header];
      if (hits.length === 0) return { range, first, tip, logs: [] };
      const read = await readSplit(reads.logs, base, range);
      const cut = await rereadCut(reads.logs, base, range, read.logs, hits, rereadConcurrency);
      span = read.halved ? shrinkSpan(span) : growSpan(span, spanStep, maxSpan);
      const logs = [...read.logs, ...cut].sort((a, b) => {
        const [blockA, indexA] = position(a);
        const [blockB, indexB] = position(b);
        return blockA - blockB || indexA - indexB;
      });
      return { range, first, tip, logs };
    },
  };
}
