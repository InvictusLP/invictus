import type { Block } from './chain.ts';

/** `revision` rises with every write to the checkpoint, including a new holder's takeover. */
export type Checkpoint = Readonly<{ height: number; hash: string; revision: number }>;
export type Row = Readonly<{ key: string; height: number; pool: string; amount: bigint; answer: number; tx: string }>;
export type Move = Readonly<{ from: number; to: number; cause: 'advance' | 'rollback' }>;

/** Raised when the checkpoint is not what the writer expected: the second fence against two writers. */
export class CasError extends Error {}

/** In-memory storage with the semantics the engine relies on: a lease, a compare-and-set checkpoint, idempotent rows. */
export function createStorage() {
  const rows = new Map<string, Row>();
  const hashes = new Map<number, string>();
  let checkpoint: Checkpoint = { height: 0, hash: 'h0', revision: 0 };
  let lease: { holder: string; expiresAt: number } | undefined;
  const moves: Move[] = [];
  const grants: { holder: string; from: number; to: number }[] = [];
  const flushes: { holder: string; at: number; answers: number[] }[] = [];
  hashes.set(0, 'h0');

  const move = (to: number, cause: Move['cause']) => {
    moves.push({ from: checkpoint.height, to, cause });
  };

  return {
    rows: (): ReadonlyMap<string, Row> => rows,
    hashes: (): ReadonlyMap<number, string> => hashes,
    checkpoint: (): Checkpoint => checkpoint,
    moves: (): readonly Move[] => moves,
    grants: (): readonly { holder: string; from: number; to: number }[] => grants,
    flushes: (): readonly { holder: string; at: number; answers: number[] }[] => flushes,

    /** Takes the lease when it is free or lapsed; false while another holder's lives. */
    acquire(holder: string, now: number, ttlMs: number): boolean {
      if (lease !== undefined && lease.expiresAt > now) return false;
      grants.push({ holder, from: now, to: now + ttlMs });
      lease = { holder, expiresAt: now + ttlMs };
      return true;
    },

    /** Extends the holder's own unexpired lease; false once it lapsed or was taken. */
    renew(holder: string, now: number, ttlMs: number): boolean {
      if (lease?.holder !== holder || lease.expiresAt <= now) return false;
      (grants.at(-1) as { to: number }).to = now + ttlMs;
      lease = { holder, expiresAt: now + ttlMs };
      return true;
    },

    /** Lapses the holder's own lease now. */
    release(holder: string, now: number): void {
      if (lease?.holder !== holder) return;
      (grants.at(-1) as { to: number }).to = Math.min((grants.at(-1) as { to: number }).to, now);
      lease = { holder, expiresAt: now };
    },

    /** A new holder moves the revision once, so a writer paused across the takeover fails its next flush. */
    takeover(): Checkpoint {
      checkpoint = { ...checkpoint, revision: checkpoint.revision + 1 };
      return checkpoint;
    },

    /** One transaction: rows on conflict do nothing, hashes, and the checkpoint moved only if it is `expected`. */
    flush(holder: string, now: number, expected: Checkpoint, blocks: readonly Block[], answer: number): void {
      if (checkpoint.revision !== expected.revision) throw new CasError('checkpoint moved');
      for (const block of blocks) {
        hashes.set(block.height, block.hash);
        for (const log of block.logs) {
          const key = `${block.height}:${log.index}`;
          if (!rows.has(key))
            rows.set(key, { key, height: block.height, pool: log.pool, amount: log.amount, answer, tx: log.tx });
        }
      }
      const last = blocks[blocks.length - 1];
      if (last === undefined) return;
      move(last.height, 'advance');
      checkpoint = { height: last.height, hash: last.hash, revision: checkpoint.revision + 1 };
      flushes.push({ holder, at: now, answers: [answer] });
    },

    /**
     * A repair is a write like a flush: stores rows the flush missed and deletes rows the audit proved orphaned, only if
     * the checkpoint is still at the revision the audit read, and moves the revision as the flush does.
     */
    repair(
      holder: string,
      now: number,
      expected: Checkpoint,
      add: readonly Row[],
      remove: readonly string[],
    ): Checkpoint {
      if (checkpoint.revision !== expected.revision) throw new CasError('checkpoint moved');
      for (const row of add) if (!rows.has(row.key)) rows.set(row.key, row);
      for (const key of remove) rows.delete(key);
      checkpoint = { ...checkpoint, revision: checkpoint.revision + 1 };
      flushes.push({ holder, at: now, answers: [] });
      return checkpoint;
    },

    /** Deletes everything above `height` and puts the checkpoint there; a height with no stored hash is refused. */
    rollback(height: number): void {
      const hash = hashes.get(height);
      if (hash === undefined) throw new RangeError(`no stored hash at ${height}`);
      for (const [key, row] of rows) if (row.height > height) rows.delete(key);
      for (const h of [...hashes.keys()]) if (h > height) hashes.delete(h);
      move(height, 'rollback');
      checkpoint = { height, hash, revision: checkpoint.revision + 1 };
    },
  };
}
