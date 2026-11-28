import type { LeaderboardPage } from '@invictus/contracts';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { offsetOf } from '../../reads/offset.ts';

/** Rows per page, the contract's bound. */
const PAGE = 50;

type Row = { rank: number; id: string; tier: number; total: string; trading: string; referral: string };

// The latest snapshot only. The view shows no account id; the page is the same for every caller but `me`.
const LATEST = `
SELECT id, extract(epoch FROM taken_at)::bigint::text AS at
FROM reward.leaderboard_snapshots ORDER BY taken_at DESC, id DESC LIMIT 1`;
const PAGE_ROWS = `
SELECT rank, public_id AS id, tier, trunc(points_total)::text AS total, trunc(points_trading)::text AS trading,
  trunc(points_referral)::text AS referral
FROM reward.leaderboard WHERE snapshot_id = $1 ORDER BY rank LIMIT $2 OFFSET $3`;
const ME = `
SELECT p.public_id AS id, l.rank, trunc(l.points_total)::text AS ranked_total, trunc(t.points_trading + t.points_referral + t.points_quests)::text AS total
FROM users.principals p
LEFT JOIN reward.totals t ON t.principal_id = p.id
LEFT JOIN reward.leaderboard l ON l.snapshot_id = $1 AND l.public_id = p.public_id
WHERE p.id = nullif(current_setting('app.principal_id', true), '')::uuid`;

/**
 * A page of the stored ranking by pseudonymous id, with the account's own place. Before the first snapshot is stored
 * there is no time to claim, so the answer is 503 rather than an empty page with a made-up time.
 */
export const listLeaderboard = handler('listLeaderboard', async (_ctx, { query }, call): Promise<LeaderboardPage> => {
  const offset = offsetOf(query.cursor);
  return call.db(call.principal(), async (client) => {
    const snapshot = (await client.query<{ id: string; at: string }>(LATEST)).rows[0];
    if (!snapshot) throw new AppError(503, 'leaderboard_unavailable', 'The ranking is not built yet');
    const rows = (await client.query<Row>(PAGE_ROWS, [snapshot.id, PAGE + 1, offset])).rows;
    const me = (
      await client.query<{ id: string; rank: number | null; ranked_total: string | null; total: string | null }>(ME, [
        snapshot.id,
      ])
    ).rows[0];
    if (!me) throw new AppError(404, 'not_found', 'No such account');
    return {
      rows: rows.slice(0, PAGE),
      size: PAGE,
      nextCursor: rows.length > PAGE ? String(offset + PAGE) : null,
      asOf: Number(snapshot.at),
      me: {
        id: me.id,
        rank: me.rank,
        total: me.ranked_total ?? me.total ?? '0',
        listed: me.rank !== null,
      },
    };
  });
});
