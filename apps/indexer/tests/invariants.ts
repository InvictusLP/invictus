// The invariants of the indexer as functions over plain data. Each returns the violations found: empty means it
// holds. The simulator checks them after a run; the pipeline's own tests reuse them on real rows.

import type { Block } from './sim/chain.ts';
import type { Move, Row } from './sim/storage.ts';

type Violations = readonly string[];

/** I1: the checkpoint never moves back except by a rollback of at most `forkBound`. */
export function checkpointNeverMovesBack(moves: readonly Move[], forkBound: number): Violations {
  return moves.flatMap((move) => {
    if (move.cause === 'advance')
      return move.to > move.from ? [] : [`advance ${move.from} → ${move.to} does not move up`];
    return move.from - move.to <= forkBound ? [] : [`rollback ${move.from} → ${move.to} is deeper than ${forkBound}`];
  });
}

/** I2: each flushed block's rows equal the canonical logs of that block, for every block up to `upTo`. */
export function rowsEqualCanonical(
  rows: ReadonlyMap<string, Row>,
  canonical: readonly Block[],
  upTo: number,
): Violations {
  const expected = new Map<string, string>();
  for (const block of canonical)
    if (block.height <= upTo)
      for (const [i, log] of block.logs.entries()) expected.set(`${block.height}:${i}`, `${log.pool}:${log.amount}`);
  const found = new Map([...rows.values()].map((row) => [row.key, `${row.pool}:${row.amount}`]));
  const keys = new Set([...expected.keys(), ...found.keys()]);
  return [...keys]
    .sort()
    .flatMap((key) => (expected.get(key) === found.get(key) ? [] : [`row ${key} differs from the canonical log`]));
}

/** I3: applying the same batch a second time changes nothing. `apply` runs the batch; `snapshot` serialises the state. */
export function applyTwiceChangesNothing(apply: () => void, snapshot: () => string): Violations {
  apply();
  const once = snapshot();
  apply();
  return snapshot() === once ? [] : ['a second application changed the state'];
}

/** I4: the stored per-pool state equals a replay of the stored rows through the handlers. */
export function stateEqualsReplay<State>(
  stored: State,
  rows: readonly Row[],
  replay: (rows: readonly Row[]) => State,
): Violations {
  return JSON.stringify(replay(rows), (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)) ===
    JSON.stringify(stored, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v))
    ? []
    : ['stored state differs from a replay of the rows'];
}

/** I5: per pool, Redis's confirmed revision is at most Postgres's, and equal once published. */
export function redisNotAhead(
  redis: ReadonlyMap<string, number>,
  postgres: ReadonlyMap<string, number>,
  published: boolean,
): Violations {
  return [...redis].flatMap(([pool, revision]) => {
    const stored = postgres.get(pool);
    if (stored === undefined || revision > stored)
      return [`${pool}: redis ${revision} is ahead of postgres ${stored ?? 'none'}`];
    return published && revision !== stored ? [`${pool}: redis ${revision} lags postgres ${stored} after publish`] : [];
  });
}

/** I6: no provisional value in Postgres; each pending value is settled or withdrawn within 2 blocks of its block. */
export function provisionalNeverStored(
  inPostgres: readonly string[],
  pending: readonly { id: string; block: number; resolved: boolean }[],
  head: number,
): Violations {
  return [
    ...inPostgres.map((id) => `provisional ${id} reached postgres`),
    ...pending
      .filter((p) => !p.resolved && head >= p.block + 2)
      .map((p) => `provisional ${p.id} is unresolved at block ${p.block + 2}`),
  ];
}

/** I7: nothing is flushed from an answer that failed validation. */
export function nothingFromInvalidAnswers(flushedAnswers: readonly number[], invalid: ReadonlySet<number>): Violations {
  return flushedAnswers
    .filter((answer) => invalid.has(answer))
    .map((answer) => `answer ${answer} failed validation but was flushed`);
}

/**
 * I8: at most one holder at a time, and no flush lands while another holder's lease is live. A holder that paused past
 * its lease and flushes while nobody else holds it is the only writer, so it is not a violation; the takeover's
 * revision bump is what stops it once someone does.
 */
export function oneWriterAtATime(
  grants: readonly { holder: string; from: number; to: number }[],
  flushes: readonly { holder: string; at: number }[],
): Violations {
  const overlaps = grants.flatMap((a, i) =>
    grants
      .slice(i + 1)
      .filter((b) => a.holder !== b.holder && a.from < b.to && b.from < a.to)
      .map((b) => `${a.holder} and ${b.holder} held the lease together`),
  );
  const outside = flushes
    .filter((flush) => grants.some((g) => g.holder !== flush.holder && g.from <= flush.at && flush.at <= g.to))
    .map((flush) => `${flush.holder} flushed at ${flush.at} inside another holder's lease`);
  return [...overlaps, ...outside];
}

/** I9: every bounded structure stays within its capacity. */
export function withinCapacity(structures: readonly { name: string; size: number; capacity: number }[]): Violations {
  return structures.filter((s) => s.size > s.capacity).map((s) => `${s.name} holds ${s.size} of ${s.capacity}`);
}
