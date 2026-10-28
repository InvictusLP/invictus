import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { SCHEMAS } from './0001_foundation.ts';
import { asMigrator } from './as-migrator.ts';

const ME = "nullif(current_setting('app.principal_id', true), '')::uuid";

// Row-level security, enabled and forced on every table of user data. Ownership compares the row's columns with the
// session's principal, in USING and WITH CHECK. Public social stats inherit the trader's visibility. The worker acts across
// accounts through its named policy; console only where a policy names it. No policy means no rows. Forcing RLS
// binds the owner too, so the few definer functions and public views below act through named `definer` policies.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DO $$ DECLARE t record; BEGIN
  FOR t IN SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'principal_id' AND NOT a.attisdropped
    WHERE c.relkind IN ('r', 'p') AND n.nspname IN (${SCHEMAS.map((s) => `'${s}'`).join(', ')}) LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t.nspname, t.relname);
    EXECUTE format('CREATE POLICY worker_all ON %I.%I TO worker USING (true) WITH CHECK (true)', t.nspname, t.relname);
    IF t.nspname || '.' || t.relname NOT IN ('audit.erasures', 'reward.leaderboard_entries', 'social.traders',
        'social.trader_stats', 'social.trader_days') THEN
      EXECUTE format($p$CREATE POLICY own ON %I.%I TO api USING (principal_id = ${ME})
        WITH CHECK (principal_id = ${ME})$p$, t.nspname, t.relname);
    END IF;
  END LOOP; END $$;

-- Tables owned through another column.
ALTER TABLE users.principals ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON users.principals TO api USING (id = ${ME}) WITH CHECK (id = ${ME});
CREATE POLICY worker_all ON users.principals TO worker USING (true) WITH CHECK (true);
ALTER TABLE reward.referrals ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY either_side ON reward.referrals FOR SELECT TO api USING (${ME} IN (referred_id, referrer_id));
CREATE POLICY attach_self ON reward.referrals FOR INSERT TO api WITH CHECK (referred_id = ${ME});
CREATE POLICY worker_all ON reward.referrals TO worker USING (true) WITH CHECK (true);
ALTER TABLE reward.referral_links ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON reward.referral_links FOR SELECT TO api USING (referrer_id = ${ME});
CREATE POLICY worker_all ON reward.referral_links TO worker USING (true) WITH CHECK (true);
ALTER TABLE social.follows ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON social.follows TO api USING (follower_id = ${ME}) WITH CHECK (follower_id = ${ME});
CREATE POLICY worker_all ON social.follows TO worker USING (true) WITH CHECK (true);

-- Public parts of social: a listed trader is visible to everyone; a trader edits only their own row.
CREATE POLICY listed_or_own ON social.traders FOR SELECT TO api USING (status = 'listed' OR principal_id = ${ME});
CREATE POLICY own_insert ON social.traders FOR INSERT TO api WITH CHECK (principal_id = ${ME});
CREATE POLICY own_update ON social.traders FOR UPDATE TO api
  USING (principal_id = ${ME}) WITH CHECK (principal_id = ${ME} AND status <> 'delisted');
-- The subqueries use social.traders' listed_or_own policy under the api role.
CREATE POLICY public_read ON social.trader_stats FOR SELECT TO api
  USING (EXISTS (SELECT 1 FROM social.traders t WHERE t.principal_id = trader_stats.principal_id));
CREATE POLICY public_read ON social.trader_days FOR SELECT TO api
  USING (EXISTS (SELECT 1 FROM social.traders t WHERE t.principal_id = trader_days.principal_id));

-- Maintainers act on these through named policies, with step-up in the console.
CREATE POLICY maintainer ON social.traders TO console USING (true) WITH CHECK (true);
CREATE POLICY maintainer ON reward.claims TO console USING (true) WITH CHECK (true);
CREATE POLICY maintainer ON compliance.suspensions TO console USING (true) WITH CHECK (true);
CREATE POLICY maintainer ON execution.fee_exemptions TO console USING (true) WITH CHECK (true);
CREATE POLICY maintainer ON reward.referral_overrides TO console USING (true) WITH CHECK (true);

-- What the definer functions and the public views below may touch, as their owner.
CREATE POLICY definer ON users.principals TO migrator USING (true) WITH CHECK (true);
CREATE POLICY definer ON users.sessions TO migrator USING (true) WITH CHECK (true);
CREATE POLICY definer ON alert.deliveries TO migrator USING (true) WITH CHECK (true);
CREATE POLICY definer ON users.identities FOR SELECT TO migrator USING (true);
CREATE POLICY definer ON wallet.wallets FOR SELECT TO migrator USING (true);
CREATE POLICY definer ON social.traders FOR SELECT TO migrator USING (true);
CREATE POLICY definer ON social.trader_wallets FOR SELECT TO migrator USING (true);
CREATE POLICY definer ON reward.leaderboard_entries FOR SELECT TO migrator USING (true);

-- Public projections without any account id. They run as their owner and show only the columns listed.
CREATE VIEW reward.leaderboard WITH (security_barrier) AS
  SELECT e.snapshot_id, e.rank, e.public_id, e.tier, e.points_trading, e.points_referral, e.points_total
  FROM reward.leaderboard_entries e;
CREATE VIEW social.published_wallets WITH (security_barrier) AS
  SELECT t.principal_id AS trader_id, w.vm, w.address
  FROM social.traders t JOIN social.trader_wallets tw USING (principal_id) JOIN wallet.wallets w ON w.id = tw.wallet_id
  WHERE t.status = 'listed' AND w.removed_at IS NULL;
GRANT SELECT ON reward.leaderboard, social.published_wallets TO api;

-- The telegram app has no database access: the api serves its queue through these two functions only (ADR-0149).
CREATE FUNCTION alert.pending_telegram(max_rows integer)
  RETURNS TABLE (delivery_id uuid, chat_id_encrypted bytea, message jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.id, i.chat_id_encrypted, d.message
  FROM alert.deliveries d
  JOIN users.identities i ON i.principal_id = d.principal_id AND i.provider = 'telegram' AND i.unlinked_at IS NULL
  WHERE d.channel = 'telegram' AND d.status = 'pending' AND i.chat_id_encrypted IS NOT NULL
  ORDER BY d.id LIMIT least(max_rows, 100)
$$;
CREATE FUNCTION alert.ack_telegram(delivery uuid, ok boolean, reason text)
  RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE alert.deliveries SET status = CASE WHEN ok THEN 'acked' ELSE 'failed' END, acked_at = now(),
    attempts = attempts + 1, error = CASE WHEN ok THEN NULL ELSE left(reason, 200) END
  WHERE id = delivery AND channel = 'telegram' AND status = 'pending'
$$;

-- A session opens before its principal is known: the only path from a verified Privy user id to app.principal_id.
-- The api stores only the hash of the opaque token it hands out; each device's session is revoked on its own.
CREATE FUNCTION users.open_session(privy_user_id text, token_hash bytea, device text, region text)
  RETURNS TABLE (principal_id uuid, principal_status text, session_id uuid, session_public_id text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE p users.principals; s users.sessions;
BEGIN
  INSERT INTO users.principals AS x (privy_user_id) VALUES (open_session.privy_user_id)
    ON CONFLICT ON CONSTRAINT principals_privy_user_id_key DO NOTHING;
  SELECT * INTO STRICT p FROM users.principals x WHERE x.privy_user_id = open_session.privy_user_id;
  INSERT INTO users.sessions (principal_id, token_hash, device, region)
    VALUES (p.id, open_session.token_hash, open_session.device, open_session.region) RETURNING * INTO s;
  PERFORM set_config('app.principal_id', p.id::text, true);
  RETURN QUERY SELECT p.id, p.status, s.id, s.public_id;
END $$;

-- Each request resumes its session by the token's hash; a revoked or unknown token returns no row.
CREATE FUNCTION users.resume_session(token_hash bytea)
  RETURNS TABLE (principal_id uuid, session_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s users.sessions;
BEGIN
  UPDATE users.sessions x SET last_active_at = now()
    WHERE x.token_hash = resume_session.token_hash AND x.revoked_at IS NULL RETURNING * INTO s;
  IF FOUND THEN
    PERFORM set_config('app.principal_id', s.principal_id::text, true);
    RETURN QUERY SELECT s.principal_id, s.id;
  END IF;
END $$;

GRANT EXECUTE ON FUNCTION alert.pending_telegram(integer), alert.ack_telegram(uuid, boolean, text),
  users.open_session(text, bytea, text, text), users.resume_session(bytea) TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  const schemas = SCHEMAS.map((s) => `'${s}'`).join(', ');
  await asMigrator(
    db,
    `
DROP FUNCTION users.resume_session(bytea), users.open_session(text, bytea, text, text),
  alert.ack_telegram(uuid, boolean, text), alert.pending_telegram(integer);
DROP VIEW social.published_wallets, reward.leaderboard;
DO $$ DECLARE p record; BEGIN
  FOR p IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname IN (${schemas}) LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
  END LOOP;
  FOR p IN SELECT n.nspname AS schemaname, c.relname AS tablename FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relrowsecurity AND n.nspname IN (${schemas}) LOOP
    EXECUTE format('ALTER TABLE %I.%I DISABLE ROW LEVEL SECURITY, NO FORCE ROW LEVEL SECURITY', p.schemaname,
      p.tablename);
  END LOOP; END $$;
`,
  );
}

export default { up, down } satisfies Migration;
