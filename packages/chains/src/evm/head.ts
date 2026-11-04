import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import type { Header, HeaderRing } from './headers.ts';
import { parseQuantity } from './quantity.ts';

const HASH = /^0x[0-9a-f]{64}$/i;
const BLOOM = /^0x[0-9a-f]{512}$/i;

function parseHeader(answer: unknown): Header {
  const h = answer as {
    number?: unknown;
    hash?: unknown;
    parentHash?: unknown;
    logsBloom?: unknown;
    timestamp?: unknown;
  } | null;
  if (!h || typeof h.hash !== 'string' || typeof h.parentHash !== 'string' || typeof h.logsBloom !== 'string')
    throw new ChainError('invalid', 'header: missing fields');
  const number = parseQuantity(h.number, 'header number');
  if (!HASH.test(h.hash) || !HASH.test(h.parentHash) || !BLOOM.test(h.logsBloom))
    throw new ChainError('invalid', 'header: malformed');
  return {
    number,
    hash: h.hash,
    parentHash: h.parentHash,
    logsBloom: h.logsBloom,
    timestamp: parseQuantity(h.timestamp, 'header timestamp'),
  };
}

async function readBlock(
  transport: Transport,
  channel: CallRequest['channel'],
  tag: string,
  ring: HeaderRing,
  expected?: number,
): Promise<Header> {
  const answer = await transport.call({
    channel,
    methodClass: 'head',
    method: 'eth_getBlockByNumber',
    params: [tag, false],
    validate: (a) => {
      const header = parseHeader(a);
      if (expected !== undefined && header.number !== expected)
        throw new ChainError('invalid', 'header: answers another block');
    },
  });
  const header = parseHeader(answer);
  ring.add(header);
  return header;
}

/** One `eth_getBlockByNumber('latest')`: the head and its bloom, kept in the ring. Poll no faster than the block time. */
export const readHead = (transport: Transport, channel: CallRequest['channel'], ring: HeaderRing): Promise<Header> =>
  readBlock(transport, channel, 'latest', ring);

/** The block the provider calls `safe`. A provider's tag can move backwards: the caller decides how far to trust it. */
export const readSafe = (transport: Transport, channel: CallRequest['channel'], ring: HeaderRing): Promise<Header> =>
  readBlock(transport, channel, 'safe', ring);

/** The header of block `number`, kept in the ring; an answer for another block is counted and the next endpoint asked. */
export async function readHeaderAt(
  transport: Transport,
  channel: CallRequest['channel'],
  number: number,
  ring: HeaderRing,
): Promise<Header> {
  return readBlock(transport, channel, `0x${number.toString(16)}`, ring, number);
}
