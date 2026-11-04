import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import type { HeaderRing } from './headers.ts';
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

/**
 * Throws `ChainError('invalid')` unless every log is well formed, was asked for, lies inside the range, is not past
 * the head and carries the hash of that block's header in the ring.
 */
export function validateLogs(logs: unknown, query: LogsQuery, ring: HeaderRing): asserts logs is RawLog[] {
  if (!Array.isArray(logs)) throw invalid('not an array');
  if (logs.length > MAX_LOGS) throw invalid('too many in one answer');
  const asked = new Set(query.topics.map((t) => t.toLowerCase()));
  const addresses =
    query.address && query.address.length > 0 ? new Set(query.address.map((a) => a.toLowerCase())) : undefined;
  const head = ring.head();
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
    topics: [query.topics],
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
