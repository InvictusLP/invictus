import { handler } from '../../http/bind.ts';
import { offsetOf } from '../../reads/offset.ts';

const PAGE = 50; // the contract's page size

type Row = { id: string; handle: string | null; at: string; depth: number; points: string; earned: string };

/**
 * The users who joined through the account, newest first, masked: a pseudonym, the username if there is one, when they
 * joined, whether directly or one step removed, and the stored points and USD they earned the account. Nothing is
 * summed here; the figures are the worker's stored ones.
 */
export const listReferred = handler('listReferred', async (_ctx, { query }, call) => {
  const offset = offsetOf(query.cursor);
  const rows = await call.db(
    call.principal(),
    async (client) =>
      (
        await client.query<Row>(
          `SELECT id, handle, extract(epoch FROM attached_at)::bigint::text AS at, depth,
                  trunc(points)::text AS points, earned_usd::text AS earned
           FROM reward.referred_page($1, $2)`,
          [PAGE + 1, offset],
        )
      ).rows,
  );
  return {
    rows: rows.slice(0, PAGE).map((row) => ({
      id: row.id,
      handle: row.handle,
      joinedAt: Number(row.at),
      kind: row.depth === 1 ? ('direct' as const) : ('indirect' as const),
      points: row.points,
      earnedUsd: row.earned,
    })),
    nextCursor: rows.length > PAGE ? String(offset + PAGE) : null,
  };
});
