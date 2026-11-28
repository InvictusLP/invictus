import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;

export class ExplorerError extends Error {
  readonly code: 'no_such_chain';
  constructor(code: ExplorerError['code']) {
    super(code);
    this.name = 'ExplorerError';
    this.code = code;
  }
}

export type ExplorerRow = Readonly<{
  chainNo: number;
  chain: string;
  name: string;
  rank: number;
  txUrl: string;
  addressUrl: string;
  checkedAt: Date | null;
}>;

/** Every explorer with its chain, in the order a link picks them (rank). `checkedAt` null: not checked, not used. */
export const listExplorers = async (db: Kysely<DB>): Promise<ExplorerRow[]> => {
  const { rows } = await sql<{
    chain_no: number;
    slug: string;
    name: string;
    rank: number;
    tx_url: string;
    address_url: string;
    checked_at: Date | null;
  }>`
    SELECT e.chain_no, c.slug, e.name, e.rank, e.tx_url, e.address_url, e.checked_at
    FROM network.explorers e JOIN network.chains c USING (chain_no)
    ORDER BY c.slug, e.rank, e.name`.execute(db);
  return rows.map((row) => ({
    chainNo: row.chain_no,
    chain: row.slug,
    name: row.name,
    rank: row.rank,
    txUrl: row.tx_url,
    addressUrl: row.address_url,
    checkedAt: row.checked_at,
  }));
};

/**
 * Adds or changes an explorer's link patterns. Admin only: a pattern is where users are sent. A changed pattern
 * clears `checked_at`, so it is not used until it has been checked again. An unknown chain is `no_such_chain`.
 */
export const setExplorer = (
  db: Kysely<DB>,
  actor: Actor,
  explorer: Readonly<{
    chainNo: number;
    name: string;
    rank: number;
    txUrl: string;
    addressUrl: string;
    reason: string;
  }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'admin');
    const chain = await sql`SELECT 1 FROM network.chains WHERE chain_no = ${explorer.chainNo}`.execute(trx);
    if (chain.rows.length === 0) throw new ExplorerError('no_such_chain');
    const before = await sql<{ rank: number; tx_url: string; address_url: string }>`
      SELECT rank, tx_url, address_url FROM network.explorers
      WHERE chain_no = ${explorer.chainNo} AND name = ${explorer.name} FOR UPDATE`.execute(trx);
    await sql`
      INSERT INTO network.explorers (chain_no, name, rank, tx_url, address_url)
      VALUES (${explorer.chainNo}, ${explorer.name}, ${explorer.rank}, ${explorer.txUrl}, ${explorer.addressUrl})
      ON CONFLICT (chain_no, name) DO UPDATE SET rank = EXCLUDED.rank, tx_url = EXCLUDED.tx_url,
        address_url = EXCLUDED.address_url,
        checked_at = CASE WHEN network.explorers.tx_url = EXCLUDED.tx_url
          AND network.explorers.address_url = EXCLUDED.address_url THEN network.explorers.checked_at END`.execute(trx);
    const old = before.rows[0];
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'explorer_set',
      subject: `${explorer.chainNo}:${explorer.name}`,
      details: {
        reason: explorer.reason,
        rank: explorer.rank,
        txUrl: explorer.txUrl,
        addressUrl: explorer.addressUrl,
        ...(old ? { previousRank: old.rank, previousTxUrl: old.tx_url, previousAddressUrl: old.address_url } : {}),
      },
      ip: actor.ip,
    });
  });
