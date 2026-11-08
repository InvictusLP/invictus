import { recordAudit } from '../../audit.ts';
import { revokeCached } from '../../auth/sessions.ts';
import { type Call, type Ctx, handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { offsetOf } from '../../reads/offset.ts';

type Row = { id: string; device: string; region: string | null; created: string; seen: string; current: boolean };

const LIST = `
SELECT public_id AS id, coalesce(device, '') AS device, region,
  extract(epoch FROM created_at)::bigint::text AS created, extract(epoch FROM last_active_at)::bigint::text AS seen,
  token_hash = decode($1, 'hex') AS current
FROM users.sessions
WHERE revoked_at IS NULL
  AND last_active_at > now() - $2 * interval '1 millisecond'
  AND created_at > now() - $3 * interval '1 millisecond'
ORDER BY last_active_at DESC, id DESC
LIMIT $4 OFFSET $5`;

/** The account's sessions that are still alive, newest first, the one of this request marked. */
export const listSessions = handler(
  'listSessions',
  async ({ settings, clock }, { query }, call): Promise<Output<'listSessions'>> => {
    const offset = offsetOf(query.cursor);
    const { sessionIdleMs, sessionAbsoluteMs } = settings()['api.gate'];
    const rows = await call.db(
      call.principal(),
      async (client) =>
        (await client.query<Row>(LIST, [call.session ?? '', sessionIdleMs, sessionAbsoluteMs, query.limit + 1, offset]))
          .rows,
    );
    const page = rows.slice(0, query.limit);
    return {
      sessions: page.map((row) => ({
        id: row.id,
        device: row.device,
        region: row.region,
        createdAt: Number(row.created),
        lastSeenAt: Number(row.seen),
        current: row.current,
      })),
      nextCursor: rows.length > query.limit ? String(offset + query.limit) : null,
      asOf: Math.floor(clock.now() / 1000),
    };
  },
);

/**
 * Marks sessions revoked in the record and tombstones them for the gate; returns each caller-session match.
 * The tombstone is written before the transaction commits: if Redis fails, the update rolls back and a retry runs the whole revocation;
 * if the commit fails after the tombstone, the session is refused while its row is live, which is the safe side.
 */
async function end(ctx: Ctx, call: Call, where: string, values: readonly unknown[]): Promise<{ current: boolean }[]> {
  return call.db(call.principal(), async (client) => {
    const { rows } = await client.query<{ hash: string; current: boolean }>(
      `UPDATE users.sessions SET revoked_at = now() WHERE revoked_at IS NULL AND ${where}
       RETURNING encode(token_hash, 'hex') AS hash, token_hash = decode($${values.length + 1}, 'hex') AS current`,
      [...values, call.session ?? ''],
    );
    const hashes = rows.map((row) => row.hash);
    if (rows.length > 0)
      await recordAudit(client, {
        action: 'session_revoke',
        principal: call.principal(),
        details: { count: rows.length },
        ip: call.ip,
      });
    await revokeCached(ctx.services.redis, ctx.env, hashes, ctx.settings()['api.gate'].sessionAbsoluteMs);
    return rows;
  });
}

/** Ends the session of this request and clears its cookie. */
export const deleteSession = handler('deleteSession', async (ctx, _input, call): Promise<undefined> => {
  await end(ctx, call, "token_hash = decode($1, 'hex')", [call.session ?? '']);
  call.cookie.clear();
});

/** Ends every session of the account but this one. */
export const endOtherSessions = handler('endOtherSessions', async (ctx, _input, call): Promise<undefined> => {
  await end(ctx, call, "token_hash <> decode($1, 'hex')", [call.session ?? '']);
});

/** Ends one session by its id; an id that is not the caller's answers 404 like one that does not exist. */
export const revokeSession = handler('revokeSession', async (ctx, { path }, call): Promise<undefined> => {
  const ended = await end(ctx, call, 'public_id = $1', [path.id]);
  if (ended.length === 0) throw new AppError(404, 'not_found', 'Not found');
  if (ended.some((row) => row.current)) call.cookie.clear();
});
