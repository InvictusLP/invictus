import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

// Read path: the worker's loops that run on every served chain take the list from the registry table, which has one
// row per chain, so a chain without an RPC endpoint of this process is still in it.
export const readEnabledChains = async (db: Kysely<DB>): Promise<string[]> => {
  const { rows } = await sql<{
    caip2: string;
  }>`SELECT caip2 FROM network.chains WHERE enabled ORDER BY chain_no`.execute(db);
  return rows.map((row) => row.caip2);
};
