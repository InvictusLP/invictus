import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import type { Header, HeaderRing } from './headers.ts';
import { parseQuantity } from './quantity.ts';

const HASH = /^0x[0-9a-f]{64}$/i;
const BLOOM = /^0x[0-9a-f]{512}$/i;

function parseHeader(answer: unknown): Header {
  const h = answer as { number?: unknown; hash?: unknown; logsBloom?: unknown } | null;
  if (!h || typeof h.hash !== 'string' || typeof h.logsBloom !== 'string')
    throw new ChainError('invalid', 'header: missing fields');
  const number = parseQuantity(h.number, 'header number');
  if (!HASH.test(h.hash) || !BLOOM.test(h.logsBloom)) throw new ChainError('invalid', 'header: malformed');
  return { number, hash: h.hash, logsBloom: h.logsBloom };
}

/** One `eth_getBlockByNumber('latest')`: the head and its bloom, kept in the ring. Poll no faster than the block time. */
export async function readHead(
  transport: Transport,
  channel: CallRequest['channel'],
  ring: HeaderRing,
): Promise<Header> {
  const answer = await transport.call({
    channel,
    methodClass: 'head',
    method: 'eth_getBlockByNumber',
    params: ['latest', false],
    validate: (a) => void parseHeader(a),
  });
  const header = parseHeader(answer);
  ring.add(header);
  return header;
}
