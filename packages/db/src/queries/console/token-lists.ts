import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;

/** The lists a maintainer curates. One for now: the verified list that discover and swap offer. */
export const TOKEN_LISTS = ['verified'] as const;
export type TokenListName = (typeof TOKEN_LISTS)[number];

export class TokenListError extends Error {
  readonly code: 'no_such_token' | 'not_listed';
  constructor(code: TokenListError['code']) {
    super(code);
    this.name = 'TokenListError';
    this.code = code;
  }
}

export type TokenListEntry = Readonly<{
  tokenId: number;
  chainNo: number;
  address: string | null;
  symbol: string | null;
  name: string | null;
  addedAt: Date;
}>;

/** The tokens in force on a list, newest first, at most `limit`. */
export const listTokenEntries = async (
  db: Kysely<DB>,
  list: TokenListName,
  limit: number,
): Promise<TokenListEntry[]> => {
  const { rows } = await sql<{
    token_id: string;
    chain_no: number;
    address: string | null;
    symbol: string | null;
    name: string | null;
    added_at: Date;
  }>`
    SELECT t.token_id, t.chain_no, encode(t.address, 'hex') AS address, t.symbol, t.name, e.added_at
    FROM asset.list_entries e JOIN asset.tokens t USING (token_id)
    WHERE e.list = ${list} AND e.removed_at IS NULL
    ORDER BY e.added_at DESC, t.token_id LIMIT ${limit}`.execute(db);
  return rows.map((row) => ({
    tokenId: Number(row.token_id),
    chainNo: row.chain_no,
    address: row.address,
    symbol: row.symbol,
    name: row.name,
    addedAt: row.added_at,
  }));
};

/** Puts a token on a list (again, if it had been taken off). Admin only. An unknown token is `no_such_token`. */
export const addTokenEntry = (
  db: Kysely<DB>,
  actor: Actor,
  entry: Readonly<{ list: TokenListName; tokenId: number; reason: string }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'admin');
    const { rows } = await sql`SELECT 1 FROM asset.tokens WHERE token_id = ${entry.tokenId}`.execute(trx);
    if (rows.length === 0) throw new TokenListError('no_such_token');
    await sql`
      INSERT INTO asset.list_entries (list, token_id) VALUES (${entry.list}, ${entry.tokenId})
      ON CONFLICT (list, token_id) DO UPDATE SET removed_at = NULL, added_at = now()
      WHERE asset.list_entries.removed_at IS NOT NULL`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'token_list_add',
      subject: `${entry.list}:${entry.tokenId}`,
      details: { reason: entry.reason },
      ip: actor.ip,
    });
  });

/** Takes a token off a list. Operator or admin: removing is the safe direction. Not on it is `not_listed`. */
export const removeTokenEntry = (
  db: Kysely<DB>,
  actor: Actor,
  entry: Readonly<{ list: TokenListName; tokenId: number; reason: string }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { rows } = await sql`
      UPDATE asset.list_entries SET removed_at = now()
      WHERE list = ${entry.list} AND token_id = ${entry.tokenId} AND removed_at IS NULL RETURNING 1`.execute(trx);
    if (rows.length === 0) throw new TokenListError('not_listed');
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'token_list_remove',
      subject: `${entry.list}:${entry.tokenId}`,
      details: { reason: entry.reason },
      ip: actor.ip,
    });
  });
