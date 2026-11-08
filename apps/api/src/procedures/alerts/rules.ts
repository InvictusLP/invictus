import type { AlertRule } from '@invictus/contracts';
import type { PrivateClient } from '../../auth/db.ts';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { offsetOf } from '../../reads/offset.ts';
import { checkCondition, subjectOf, subjectText } from './kinds.ts';

type Row = {
  id: string;
  kind: AlertRule['kind'];
  subject: string | null;
  condition: AlertRule['condition'];
  delivery: AlertRule['delivery'];
  enabled: boolean;
  muted: string | null;
  fired: string | null;
  revision: string;
};

const COLUMNS = `public_id AS id, kind, subject, condition, delivery, enabled,
  extract(epoch FROM muted_until)::bigint::text AS muted, extract(epoch FROM last_fired_at)::bigint::text AS fired,
  revision::text AS revision`;
const PRINCIPAL = "nullif(current_setting('app.principal_id', true), '')::uuid";

const ruleOf = (row: Row): AlertRule => ({
  id: row.id,
  kind: row.kind,
  subject: subjectOf(row.subject),
  condition: row.condition,
  delivery: row.delivery,
  enabled: row.enabled,
  mutedUntil: row.muted === null ? null : Number(row.muted),
  lastFiredAt: row.fired === null ? null : Number(row.fired),
  revision: Number(row.revision),
});

const STALE = () => new AppError(409, 'stale_revision', 'The rule changed since it was read');
const NOT_FOUND = () => new AppError(404, 'not_found', 'Not found');

/** The account's rules that are not deleted, oldest first, optionally about one subject. */
export const listAlertRules = handler('listAlertRules', async ({ clock }, { query }, call) => {
  const offset = offsetOf(query.cursor);
  const about = query.subject?.startsWith('account:') ? null : (query.subject ?? undefined);
  const rows = await call.db(
    call.principal(),
    async (client) =>
      (
        await client.query<Row>(
          `SELECT ${COLUMNS} FROM alert.rules
           WHERE deleted_at IS NULL AND ($1::boolean OR subject IS NOT DISTINCT FROM $2)
           ORDER BY id LIMIT $3 OFFSET $4`,
          [about === undefined, about ?? null, query.limit + 1, offset],
        )
      ).rows,
  );
  return {
    rules: rows.slice(0, query.limit).map(ruleOf),
    nextCursor: rows.length > query.limit ? String(offset + query.limit) : null,
    asOf: Math.floor(clock.now() / 1000),
  };
});

/**
 * Creates a rule of one kind: the subject and the condition must be the ones the kind needs, and an account keeps at
 * most `maxRules` rules (the account row is locked so two creates cannot both pass the count).
 */
export const createAlertRule = handler('createAlertRule', async ({ settings }, { body }, call) => {
  checkCondition(body.kind, body.condition);
  const subject = subjectText(body.kind, body.subject);
  const { maxRules } = settings()['api.alerts'];
  return call.db(call.principal(), async (client: PrivateClient) => {
    await client.query(`SELECT 1 FROM users.principals WHERE id = ${PRINCIPAL} FOR UPDATE`);
    const held = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM alert.rules WHERE deleted_at IS NULL',
    );
    if (Number(held.rows[0]?.n) >= maxRules) throw new AppError(409, 'rule_limit', `At most ${maxRules} rules`);
    const { rows } = await client.query<Row>(
      `INSERT INTO alert.rules (principal_id, kind, subject, condition, delivery, schema_version)
       VALUES (${PRINCIPAL}, $1, $2, $3, $4, 1) RETURNING ${COLUMNS}`,
      [body.kind, subject, JSON.stringify(body.condition), JSON.stringify(body.delivery)],
    );
    return ruleOf(rows[0] as Row);
  });
});

/** Changes a rule on its current revision: another revision is 409, a rule that is not the account's is 404. */
export const updateAlertRule = handler('updateAlertRule', async (_ctx, { path, body }, call) =>
  call.db(call.principal(), async (client) => {
    const current = (
      await client.query<{ kind: string; revision: string }>(
        'SELECT kind, revision::text AS revision FROM alert.rules WHERE public_id = $1 AND deleted_at IS NULL FOR UPDATE',
        [path.id],
      )
    ).rows[0];
    if (!current) throw NOT_FOUND();
    if (Number(current.revision) !== body.revision) throw STALE();
    if (body.condition) checkCondition(current.kind, body.condition);
    const { rows } = await client.query<Row>(
      `UPDATE alert.rules SET
         enabled = coalesce($2::boolean, enabled),
         muted_until = CASE WHEN $3::boolean THEN to_timestamp($4::bigint) ELSE muted_until END,
         condition = coalesce($5::jsonb, condition),
         delivery = coalesce($6::jsonb, delivery),
         revision = revision + 1
       WHERE public_id = $1 RETURNING ${COLUMNS}`,
      [
        path.id,
        body.enabled ?? null,
        body.mutedUntil !== undefined,
        body.mutedUntil ?? null,
        body.condition ? JSON.stringify(body.condition) : null,
        body.delivery ? JSON.stringify(body.delivery) : null,
      ],
    );
    return ruleOf(rows[0] as Row);
  }),
);

/** Deletes a rule from the account's view and from evaluation; its notifications stay. */
export const deleteAlertRule = handler('deleteAlertRule', async (_ctx, { path }, call): Promise<undefined> => {
  const { rowCount } = await call.db(call.principal(), (client) =>
    client.query(
      `UPDATE alert.rules SET deleted_at = now(), enabled = false, revision = revision + 1
       WHERE public_id = $1 AND deleted_at IS NULL`,
      [path.id],
    ),
  );
  if (!rowCount) throw NOT_FOUND();
});
