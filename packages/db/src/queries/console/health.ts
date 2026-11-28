import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type ChainHealth = Readonly<{
  chainNo: number;
  slug: string;
  head: Readonly<{ latestBlock: bigint | null; updatedAt: Date }> | null;
  /** Each dataset the indexer follows on the chain, as its checkpoint says. */
  cursors: readonly Readonly<{ dataset: string; cursorBlock: bigint; updatedAt: Date }>[];
}>;

export type RpcHealth = Readonly<{
  chainNo: number;
  provider: string;
  latencyMs: number | null;
  checkedAt: Date;
  /** The last `windowHours` hours of calls. */
  requests: bigint;
  errors: bigint;
}>;

/** The chains with their head and the indexer's cursors, in chain order. A chain with no head is `head: null`. */
export const readChainHealth = async (db: Kysely<DB>): Promise<ChainHealth[]> => {
  const { rows } = await sql<{
    chain_no: number;
    slug: string;
    latest_block: string | null;
    head_at: Date | null;
    dataset: string | null;
    cursor_block: string | null;
    cursor_at: Date | null;
  }>`
    SELECT c.chain_no, c.slug, h.latest_block, h.updated_at AS head_at, k.dataset, k.cursor_block, k.updated_at AS cursor_at
    FROM network.chains c
    LEFT JOIN network.heads h USING (chain_no)
    LEFT JOIN network.checkpoints k ON k.chain_no = c.chain_no AND k.scope = ''
    ORDER BY c.chain_no, k.dataset`.execute(db);
  type Mutable = Omit<ChainHealth, 'cursors'> & { cursors: ChainHealth['cursors'][number][] };
  const chains = new Map<number, Mutable>();
  for (const row of rows) {
    const chain = chains.get(row.chain_no) ?? {
      chainNo: row.chain_no,
      slug: row.slug,
      head: row.head_at
        ? { latestBlock: row.latest_block === null ? null : BigInt(row.latest_block), updatedAt: row.head_at }
        : null,
      cursors: [],
    };
    if (row.dataset !== null && row.cursor_block !== null && row.cursor_at !== null)
      chain.cursors.push({ dataset: row.dataset, cursorBlock: BigInt(row.cursor_block), updatedAt: row.cursor_at });
    chains.set(row.chain_no, chain);
  }
  return [...chains.values()];
};

/** Each provider's last check and its calls and errors over the last `windowHours` hours, per chain, in one query. */
export const readRpcHealth = async (db: Kysely<DB>, now: Date, windowHours: number): Promise<RpcHealth[]> => {
  const since = new Date(now.getTime() - windowHours * 3_600_000);
  const { rows } = await sql<{
    chain_no: number;
    provider: string;
    latency_ms: number | null;
    checked_at: Date;
    requests: string | null;
    errors: string | null;
  }>`
    WITH used AS (
      SELECT chain_no, provider, sum(requests) AS requests, sum(errors) AS errors
      FROM network.rpc_usage WHERE bucket >= ${since} AND chain_no IS NOT NULL GROUP BY chain_no, provider)
    SELECT r.chain_no, r.provider, r.latency_ms, r.checked_at, u.requests, u.errors
    FROM network.rpc_health r LEFT JOIN used u USING (chain_no, provider)
    ORDER BY r.chain_no, r.provider`.execute(db);
  return rows.map((row) => ({
    chainNo: row.chain_no,
    provider: row.provider,
    latencyMs: row.latency_ms,
    checkedAt: row.checked_at,
    requests: BigInt(row.requests ?? 0),
    errors: BigInt(row.errors ?? 0),
  }));
};
