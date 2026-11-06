import type { RawLog } from '@invictus/chains';
import { revisionOf } from '@invictus/data';
import { createEvmDecoder, type DecodeError } from '@invictus/protocols';
import type { Source } from '../define.ts';

/** A log of a followed emitter, decoded completely. */
export type IndexedEvent = Readonly<{
  /** `<Source>:<Event>`, the key of its handler. */
  key: string;
  /** The pair and the source it came from. */
  pair: string;
  source: string;
  emitter: string;
  args: Readonly<Record<string, unknown>>;
  block: number;
  logIndex: number;
  blockHash: string;
  txHash: string;
  txIndex: number;
  revision: bigint;
  timeMs: number;
}>;

/** A log that did not decode: kept with its reason, and the batch goes on. */
export type Quarantined = Readonly<{ key: string; reason: DecodeError['reason']; message: string; raw: RawLog }>;

export type Decoder = (log: RawLog, source: string, timeMs: number) => IndexedEvent | Quarantined;

/** One strict decoder per source ABI, built once. */
export function createDecoder(pair: string, sources: ReadonlyMap<string, Pick<Source, 'abi'>>): Decoder {
  const decoders = new Map([...sources].map(([name, source]) => [name, createEvmDecoder(source.abi)]));
  return (log, source, timeMs) => {
    const decode = decoders.get(source);
    const block = Number(BigInt(log.blockNumber));
    const logIndex = Number(BigInt(log.logIndex));
    // The same key on every path, so a quarantined log is found and replayed under one name.
    const key = `${log.blockHash}:${logIndex}`;
    if (decode === undefined) return { key, reason: 'unknown-event', message: `No source ${source}`, raw: log };
    const result = decode(log);
    if (!result.ok) return { key, reason: result.error.reason, message: result.error.message, raw: log };
    return {
      key: `${source}:${result.eventName}`,
      pair,
      source,
      emitter: log.address.toLowerCase(),
      args: result.args,
      block,
      logIndex,
      blockHash: log.blockHash.toLowerCase(),
      txHash: log.transactionHash.toLowerCase(),
      txIndex: Number(BigInt(log.transactionIndex)),
      revision: revisionOf(block, logIndex),
      timeMs,
    };
  };
}

export const isQuarantined = (value: IndexedEvent | Quarantined): value is Quarantined => 'reason' in value;
