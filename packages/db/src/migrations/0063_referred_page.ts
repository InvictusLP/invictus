import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A referrer sees who joined through them, masked: the pseudonym (`public_id`) and the username if the user set one,
// nothing else. The users' own rows are private to them, so the page is read through this one function. It takes no
// account argument: it answers for the account of the request and no other, and for a suspended, closed or erased
// user it gives no handle.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE POLICY definer_referred_read ON reward.referral_links FOR SELECT TO migrator USING (true);
CREATE FUNCTION reward.referred_page(max_rows integer, skip integer)
  RETURNS TABLE (id text, handle text, attached_at timestamptz, depth smallint, points numeric, earned_usd numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p.public_id, CASE WHEN p.status = 'active' THEN p.username END, l.attached_at, l.depth, l.points, l.earned_usd
  FROM reward.referral_links l
  JOIN users.principals p ON p.id = l.referred_id
  WHERE l.referrer_id = nullif(current_setting('app.principal_id', true), '')::uuid
  ORDER BY l.attached_at DESC, l.referred_id DESC
  LIMIT least(max_rows, 51) OFFSET skip
$$;
GRANT EXECUTE ON FUNCTION reward.referred_page(integer, integer) TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    'DROP FUNCTION reward.referred_page(integer, integer); DROP POLICY definer_referred_read ON reward.referral_links;',
  );
}

export default { up, down } satisfies Migration;
