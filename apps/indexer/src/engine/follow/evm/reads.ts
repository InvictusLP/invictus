import { getLogs, type HeaderRing, readHead, readHeaderAt, type Transport } from '@invictus/chains';
import type { ChainReads } from '../range.ts';

/** The reads of one chain over its transport, on the live channel. Every header read lands in `ring`. */
export const chainReads = (transport: Transport, ring: HeaderRing): ChainReads => ({
  head: () => readHead(transport, 'live', ring),
  header: (number) => readHeaderAt(transport, 'live', number, ring),
  logs: (query) => getLogs(transport, 'live', query, ring),
});
