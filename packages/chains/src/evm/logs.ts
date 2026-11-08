import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import type { Header, HeaderRing } from './headers.ts';
import { parseQuantity } from './quantity.ts';

const HASH = /^0x[0-9a-f]{64}$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HEX = /^0x(?:[0-9a-f]{2})*$/i;
const MAX_LOGS = 50_000;

export type LogsQuery = {
  readonly fromBlock: number;
  readonly toBlock: number;
  readonly address?: readonly string[];
  /** The topic0 values asked for; a log with another topic0 is refused. */
  readonly topics: readonly string[];
  /**
   * Filters on topic1 to topic3, in order: `null` accepts any value, a list accepts a log whose topic is one of its
   * values (a bounded OR list, 1 to 32 values of 32 bytes). A log that lacks a filtered topic is refused.
   */
  readonly indexed?: readonly (readonly string[] | null)[];
  /** Reads this one block by its hash instead of the range; `fromBlock` and `toBlock` are then its number. */
  readonly blockHash?: string;
};

export type RawLog = {
  readonly address: string;
  readonly topics: readonly string[];
  readonly data: string;
  readonly blockNumber: string;
  readonly blockHash: string;
  readonly transactionHash: string;
  readonly transactionIndex: string;
  readonly logIndex: string;
  readonly removed?: boolean;
};

const invalid = (why: string) => new ChainError('invalid', `logs: ${why}`);

/** The most values one indexed topic may list, which bounds the filter an endpoint is sent. */
export const MAX_TOPIC_VALUES = 32;

/** The `topics` of an `eth_getLogs` filter for the query; throws `RangeError` on a filter that is out of bounds. */
function topicFilter(query: LogsQuery): (readonly string[] | null)[] {
  const indexed = query.indexed ?? [];
  if (indexed.length > 3) throw new RangeError('At most three indexed topics can be filtered');
  for (const values of indexed) {
    if (values === null) continue;
    if (values.length < 1 || values.length > MAX_TOPIC_VALUES) {
      throw new RangeError(`An indexed topic lists 1 to ${MAX_TOPIC_VALUES} values`);
    }
    if (!values.every((value) => HASH.test(value))) throw new RangeError('An indexed topic value is 32 bytes of hex');
  }
  // Trailing nulls say nothing; leave them off.
  const trimmed = [...indexed];
  while (trimmed.at(-1) === null) trimmed.pop();
  return [query.topics, ...trimmed];
}

/** Throws `ChainError('invalid')` unless every log is well formed, was asked for and lies inside the range. */
function validateShape(logs: unknown, query: LogsQuery): asserts logs is RawLog[] {
  if (!Array.isArray(logs)) throw invalid('not an array');
  if (logs.length > MAX_LOGS) throw invalid('too many in one answer');
  const asked = new Set(query.topics.map((t) => t.toLowerCase()));
  const wanted = (query.indexed ?? []).map((values) => values && new Set(values.map((v) => v.toLowerCase())));
  const addresses =
    query.address && query.address.length > 0 ? new Set(query.address.map((a) => a.toLowerCase())) : undefined;
  for (const log of logs as RawLog[]) {
    if (typeof log !== 'object' || log === null) throw invalid('entry is not an object');
    if (
      typeof log.address !== 'string' ||
      !ADDRESS.test(log.address) ||
      !Array.isArray(log.topics) ||
      log.topics.length < 1 ||
      log.topics.length > 4
    )
      throw invalid('bad address or topics');
    if (!log.topics.every((t) => typeof t === 'string' && HASH.test(t))) throw invalid('bad topic');
    if (!asked.has(log.topics[0]?.toLowerCase() ?? '')) throw invalid('topic0 was not asked for');
    for (const [i, values] of wanted.entries()) {
      if (values && !values.has(log.topics[i + 1]?.toLowerCase() ?? ''))
        throw invalid('an indexed topic was not asked for');
    }
    if (typeof log.data !== 'string' || !HEX.test(log.data)) throw invalid('bad data');
    if (addresses && !addresses.has(log.address.toLowerCase())) throw invalid('address was not asked for');
    if (typeof log.blockHash !== 'string' || typeof log.transactionHash !== 'string') throw invalid('bad hash');
    if (!HASH.test(log.blockHash) || !HASH.test(log.transactionHash)) throw invalid('bad hash');
    parseQuantity(log.logIndex, 'log index');
    parseQuantity(log.transactionIndex, 'transaction index');
    if (log.removed === true) throw invalid('removed log');
    const block = parseQuantity(log.blockNumber, 'log block');
    if (block < query.fromBlock || block > query.toBlock) throw invalid('outside the requested range');
    if (query.blockHash !== undefined && log.blockHash.toLowerCase() !== query.blockHash.toLowerCase())
      throw invalid('block hash was not asked for');
  }
}

/**
 * Throws `ChainError('invalid')` unless every log is well formed, was asked for, lies inside the range, is not past
 * the head and carries the hash of that block's header in the ring.
 */
export function validateLogs(logs: unknown, query: LogsQuery, ring: HeaderRing): asserts logs is RawLog[] {
  validateShape(logs, query);
  const head = ring.head();
  for (const log of logs) {
    const block = parseQuantity(log.blockNumber, 'log block');
    if (head !== undefined && block > head) throw invalid('past the head');
    // A block whose header is not known cannot be checked, so its logs are not trusted.
    const header = ring.get(block);
    if (!header) throw invalid('header of the block is not known');
    if (header.hash.toLowerCase() !== log.blockHash.toLowerCase()) throw invalid('block hash differs from the header');
  }
}

const hex = (n: number) => `0x${n.toString(16)}`;

/** One `eth_getLogs` over the whole range (or one block by hash), its answer validated; an endpoint that fails it is counted and skipped. */
export async function getLogs(
  transport: Transport,
  channel: CallRequest['channel'],
  query: LogsQuery,
  ring: HeaderRing,
): Promise<RawLog[]> {
  const filter = {
    ...(query.blockHash === undefined
      ? { fromBlock: hex(query.fromBlock), toBlock: hex(query.toBlock) }
      : { blockHash: query.blockHash }),
    ...(query.address && { address: query.address }),
    topics: topicFilter(query),
  };
  const result = await transport.call({
    channel,
    methodClass: 'logs',
    method: 'eth_getLogs',
    params: [filter],
    validate: (answer) => validateLogs(answer, query, ring),
  });
  return result as RawLog[];
}

/**
 * The logs of a long range with the header of every block that holds one, for a reader that needs the block times and
 * cannot hold a header for each block of the range (a backfill of days). The answer is checked for form first; then
 * the header of each distinct block is read (`concurrency` at a time, kept in the ring) and a log whose block hash is
 * not its header's is refused, as is a header that differs from the ring's own for that block (the ring keeps its
 * header) and a block past the head the ring knew when the call began (callers read the head first). The ring must hold at least as many headers as the answer has blocks. O(logs + blocks) reads of headers.
 */
export async function getLogsWithHeaders(
  transport: Transport,
  channel: CallRequest['channel'],
  query: LogsQuery,
  ring: HeaderRing,
  readHeader: (block: number) => Promise<Header>,
  concurrency: number,
): Promise<{ logs: RawLog[]; headers: ReadonlyMap<number, Header> }> {
  const filter = {
    fromBlock: hex(query.fromBlock),
    toBlock: hex(query.toBlock),
    ...(query.address && { address: query.address }),
    topics: topicFilter(query),
  };
  const logs = (await transport.call({
    channel,
    methodClass: 'logs',
    method: 'eth_getLogs',
    params: [filter],
    validate: (answer) => validateShape(answer, query),
  })) as RawLog[];
  // The head the caller's ring knew before the headers were read: reading them moves the ring's head to the highest log
  // block, so a head taken after would never refuse a block past it.
  const head = ring.head();
  const blocks = [...new Set(logs.map((log) => parseQuantity(log.blockNumber, 'log block')))];
  const headers = new Map<number, Header>();
  let next = 0;
  // After one worker fails the others read no further header: the answer is refused, and each read costs the budget.
  let failed = false;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(concurrency, blocks.length)) }, async () => {
      while (!failed && next < blocks.length) {
        const block = blocks[next++] as number;
        // A header the ring already held is the canonical one: a fresh read that disagrees is another fork's, and the
        // reader that stored it in the ring must not leave it there.
        const known = ring.get(block);
        try {
          const header = await readHeader(block);
          if (known && known.hash.toLowerCase() !== header.hash.toLowerCase()) {
            ring.add(known);
            throw invalid('header differs from the one the ring holds');
          }
          headers.set(block, header);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  for (const log of logs) {
    const block = parseQuantity(log.blockNumber, 'log block');
    const header = headers.get(block);
    if (!header || header.hash.toLowerCase() !== log.blockHash.toLowerCase())
      throw invalid('block hash differs from the header');
    if (head !== undefined && block > head) throw invalid('past the head');
  }
  return { logs, headers };
}
