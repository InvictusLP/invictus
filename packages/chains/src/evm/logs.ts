import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import type { HeaderRing } from './headers.ts';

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
};

export type RawLog = {
  readonly address: string;
  readonly topics: readonly string[];
  readonly data: string;
  readonly blockNumber: string;
  readonly blockHash: string;
  readonly transactionHash: string;
  readonly logIndex: string;
  readonly removed?: boolean;
};

const invalid = (why: string) => new ChainError('invalid', `logs: ${why}`);

/**
 * Throws `ChainError('invalid')` unless every log is well formed, was asked for, lies inside the range, is not past
 * the head and, where the ring knows the block, carries that header's hash.
 */
export function validateLogs(logs: unknown, query: LogsQuery, ring: HeaderRing): asserts logs is RawLog[] {
  if (!Array.isArray(logs)) throw invalid('not an array');
  if (logs.length > MAX_LOGS) throw invalid('too many in one answer');
  const asked = new Set(query.topics.map((t) => t.toLowerCase()));
  const head = ring.head();
  for (const log of logs as RawLog[]) {
    if (typeof log !== 'object' || log === null) throw invalid('entry is not an object');
    if (!ADDRESS.test(log.address) || !Array.isArray(log.topics) || log.topics.length < 1 || log.topics.length > 4)
      throw invalid('bad address or topics');
    if (!log.topics.every((t) => HASH.test(t))) throw invalid('bad topic');
    if (!asked.has(log.topics[0]?.toLowerCase() ?? '')) throw invalid('topic0 was not asked for');
    if (typeof log.data !== 'string' || !HEX.test(log.data)) throw invalid('bad data');
    if (!HASH.test(log.blockHash) || !HASH.test(log.transactionHash)) throw invalid('bad hash');
    if (log.removed === true) throw invalid('removed log');
    const block = Number(log.blockNumber);
    if (!Number.isSafeInteger(block) || block < query.fromBlock || block > query.toBlock)
      throw invalid('outside the requested range');
    if (head !== undefined && block > head) throw invalid('past the head');
    const header = ring.get(block);
    if (header && header.hash.toLowerCase() !== log.blockHash.toLowerCase())
      throw invalid('block hash differs from the header');
  }
}

const hex = (n: number) => `0x${n.toString(16)}`;

/** One `eth_getLogs` over the whole range, its answer validated; an endpoint that fails it is counted and skipped. */
export async function getLogs(
  transport: Transport,
  channel: CallRequest['channel'],
  query: LogsQuery,
  ring: HeaderRing,
): Promise<RawLog[]> {
  const filter = {
    fromBlock: hex(query.fromBlock),
    toBlock: hex(query.toBlock),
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
