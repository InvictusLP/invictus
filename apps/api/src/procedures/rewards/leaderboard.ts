import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { offsetOf } from '../../reads/offset.ts';

const PAGE = 50;
const OWN = "nullif(current_setting('app.principal_id', true), '')::uuid";

type Entry = { rank: number; id: string; tier: number; total: string; trading: string; referral: string };
type Snapshot = { id: string; at: string };

const SNAPSHOT = `SELECT id, extract(epoch FROM taken_at)::bigint::text AS at
                  FROM reward.leaderboard_snapshots ORDER BY taken_at DESC, id DESC LIMIT 1`;
const ENTRY = `SELECT rank, public_id AS id, tier, trunc(points_total)::text AS total, trunc(points_trading)::text AS trading,
                      trunc(points_referral)::text AS referral
               FROM reward.leaderboard`;

/**
 * The newest stored ranking by pseudonym, `rank` order, with the account's own place. The ranking is the worker's
 * snapshot, read through a view that carries no account id; nothing is ranked or summed per request. An account the
 * snapshot does not list (opted out, or newer than the snapshot) gets `rank` null, `listed` false and its own stored
 * total. No snapshot yet is 503, never an empty ranking dated now.
 */
export const listLeaderboard = handler('listLeaderboard', async (_ctx, { query }, call) => {
  const after = offsetOf(query.cursor);
  return call.db(call.principal(), async (client) => {
    const snapshot = (await client.query<Snapshot>(SNAPSHOT)).rows[0];
    if (!snapshot) throw new AppError(503, 'leaderboard_unavailable', 'The ranking is not ready');
    const rows = (
      await client.query<Entry>(`${ENTRY} WHERE snapshot_id = $1 AND rank > $2 ORDER BY rank LIMIT $3`, [
        snapshot.id,
        after,
        PAGE + 1,
      ])
    ).rows;
    const mine = (
      await client.query<{ id: string; stored: string | null }>(
        `SELECT p.public_id AS id,
                (SELECT trunc(t.points_trading + t.points_referral + t.points_quests)::text
                 FROM reward.totals t WHERE t.principal_id = p.id) AS stored
         FROM users.principals p WHERE p.id = ${OWN}`,
      )
    ).rows[0];
    if (!mine) throw new Error('the principal of a session has no row');
    const own = (
      await client.query<Entry>(`${ENTRY} WHERE snapshot_id = $1 AND public_id = $2`, [snapshot.id, mine.id])
    ).rows[0];
    const page = rows.slice(0, PAGE);
    return {
      rows: page.map((row) => ({
        rank: row.rank,
        id: row.id,
        tier: row.tier,
        total: row.total,
        trading: row.trading,
        referral: row.referral,
      })),
      size: PAGE,
      nextCursor: rows.length > PAGE ? String(page[PAGE - 1]?.rank) : null,
      asOf: Number(snapshot.at),
      me: { id: mine.id, rank: own?.rank ?? null, total: own?.total ?? mine.stored ?? '0', listed: own !== undefined },
    };
  });
});
