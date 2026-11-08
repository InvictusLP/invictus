import type { RawLog } from '@invictus/chains';
import { revisionOf } from '@invictus/data';
import type { ChainRead } from '../define.ts';
import type { Registry } from '../registry.ts';
import { childAddress } from '../sources/factory.ts';
import type { Snapshot } from '../sources/snapshot.ts';
import type { Sources } from '../sources/verify.ts';
import type { BatchContext } from './context.ts';
import { createDecoder, type Decoder, type IndexedEvent, isQuarantined, type Quarantined } from './decode.ts';
import { dispatch } from './dispatch.ts';

type Pair = Registry['pairs'][number];

/** The key of a pair inside one chain's snapshot. */
export const pairKey = (pair: Pair): string => `${pair.protocol}/${pair.variant.name}`;

/** Puts the addresses a variant is deployed at on this chain in the snapshot; a deployment's role names its source. */
export function seedSnapshot(pairs: readonly Pair[], snapshot: Snapshot): void {
  for (const pair of pairs)
    for (const deployment of pair.variant.deployments) {
      if (deployment.chain !== pair.chain.id) continue;
      if (pair.variant.sources[deployment.role] === undefined)
        throw new Error(`${pairKey(pair)}: deployment role ${deployment.role} names no source`);
      snapshot.add(deployment.address.toLowerCase(), { pair: pairKey(pair), source: deployment.role });
    }
}

export type IndexInput = Readonly<{
  pairs: readonly Pair[];
  snapshot: Snapshot;
  sources: Sources;
  read?: ChainRead;
  batch: BatchContext;
  logs: readonly RawLog[];
  /** The block time of a block of the batch, in milliseconds. */
  timeMsOf: (block: number) => number;
}>;

/**
 * Decodes the logs of the followed emitters and runs their handlers in revision order. A factory event adds its child
 * first, so a pool created and used in one batch is already ours; an emitter nobody knows is verified in one round and
 * skipped when foreign. A log that does not decode is returned, not thrown.
 */
export async function indexBatch(input: IndexInput): Promise<readonly Quarantined[]> {
  const { pairs, snapshot, sources, batch, timeMsOf } = input;
  const byKey = new Map(pairs.map((pair) => [pairKey(pair), pair]));
  const decoders = new Map<string, Decoder>(
    pairs.map((pair) => [pairKey(pair), createDecoder(pairKey(pair), new Map(Object.entries(pair.variant.sources)))]),
  );
  const revision = (log: RawLog) => revisionOf(Number(BigInt(log.blockNumber)), Number(BigInt(log.logIndex)));
  const logs = [...input.logs].sort((a, b) => (revision(a) < revision(b) ? -1 : revision(a) > revision(b) ? 1 : 0));

  // Read curve flags in one batch per source, before any child enters the snapshot.
  const excluded = new Set<string>();
  for (const pair of pairs) {
    for (const source of Object.values(pair.variant.sources)) {
      const ref = source.address;
      if (!source.acceptCreated || !ref) continue;
      const announcements: IndexedEvent[] = [];
      for (const log of logs) {
        const entry = snapshot.get(log.address.toLowerCase());
        if (entry?.pair !== pairKey(pair) || entry.source !== ref.source) continue;
        const decoded = (decoders.get(entry.pair) as Decoder)(
          log,
          entry.source,
          timeMsOf(Number(BigInt(log.blockNumber))),
        );
        if (!isQuarantined(decoded) && decoded.key === `${ref.source}:${ref.event}`) announcements.push(decoded);
      }
      if (announcements.length === 0) continue;
      const accepted = await source.acceptCreated(
        announcements.map((event) => event.args),
        input.read ??
          (async () => {
            throw new Error('creation filter requires chain reads');
          }),
      );
      if (accepted.length !== announcements.length)
        throw new Error('creation filter answered a different number of pools');
      announcements.forEach((event, i) => {
        if (accepted[i] !== true) excluded.add(`${event.blockHash}:${event.logIndex}`);
      });
    }
  }

  const events: IndexedEvent[] = [];
  const quarantined: Quarantined[] = [];

  const decode = (log: RawLog): void => {
    const entry = snapshot.get(log.address.toLowerCase());
    if (entry === undefined) return;
    const pair = byKey.get(entry.pair) as Pair;
    const result = (decoders.get(entry.pair) as Decoder)(log, entry.source, timeMsOf(Number(BigInt(log.blockNumber))));
    if (isQuarantined(result)) {
      quarantined.push(result);
      return;
    }
    if (excluded.has(`${result.blockHash}:${result.logIndex}`)) return;
    const children: { address: string; source: string }[] = [];
    for (const [name, source] of Object.entries(pair.variant.sources)) {
      const ref = source.address;
      if (ref === undefined || ref.source !== entry.source || `${ref.source}:${ref.event}` !== result.key) continue;
      const child = childAddress(ref, result.args);
      if (child === undefined) {
        quarantined.push({
          key: `${result.blockHash}:${result.logIndex}`,
          reason: 'malformed-data',
          message: `${ref.parameter} is not an address`,
          raw: log,
        });
        return;
      }
      children.push({ address: child, source: name });
    }
    for (const child of children) snapshot.add(child.address, { pair: entry.pair, source: child.source });
    events.push(result);
  };

  const unknown: RawLog[] = [];
  for (const log of logs) {
    if (snapshot.get(log.address.toLowerCase()) === undefined) unknown.push(log);
    else decode(log);
  }
  const asked = [...new Set(unknown.map((log) => log.address.toLowerCase()))];
  const outcomes = await sources.resolve(asked);
  for (const [address, outcome] of outcomes)
    if (outcome === 'failed') throw new Error(`could not verify emitter ${address}`);
  for (const log of unknown) decode(log);

  dispatch(
    events,
    (event) => {
      const pair = byKey.get(event.pair) as Pair;
      const named = pair.variant.sources[event.source]?.poolOf?.(event.args);
      return {
        pool: named === undefined ? event.emitter : `${event.emitter}:${named.toLowerCase()}`,
        handler: pair.handlers.get(event.key),
      };
    },
    batch,
  );
  return quarantined;
}
