import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

const ME = "nullif(current_setting('app.principal_id', true), '')::uuid";

// The one-time code that links a Telegram chat to an account. One row per account, so a new code ends the one before it;
// only the code's SHA-256 is kept. The bot reaches the database through no role of its own: the api redeems a code
// through `users.link_telegram`, which acts across accounts because the chat that redeems it has no session.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE users.telegram_link_codes (                      -- api; RLS
  principal_id uuid PRIMARY KEY REFERENCES users.principals,
  code_hash    bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),  -- redeem by hash
  expires_at   timestamptz NOT NULL
);
ALTER TABLE users.telegram_link_codes ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY own ON users.telegram_link_codes TO api USING (principal_id = ${ME}) WITH CHECK (principal_id = ${ME});
GRANT SELECT, INSERT, UPDATE ON users.telegram_link_codes TO api;
-- What the definer function may do as its owner: consume a code, and write only a Telegram identity.
CREATE POLICY definer ON users.telegram_link_codes TO migrator USING (true) WITH CHECK (true);
CREATE POLICY definer_telegram_insert ON users.identities FOR INSERT TO migrator WITH CHECK (provider = 'telegram');
CREATE POLICY definer_telegram_update ON users.identities FOR UPDATE TO migrator
  USING (provider = 'telegram') WITH CHECK (provider = 'telegram');

-- Consumes a live code and links the chat to its account, replacing a chat linked before. 'invalid' for a code that
-- is unknown, expired or used; 'taken' (the code is kept) when this Telegram user is linked to another account.
CREATE FUNCTION users.link_telegram(code_hash bytea, subject text, chat_id_encrypted bytea)
  RETURNS TABLE (status text, principal_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE owner uuid;
BEGIN
  SELECT c.principal_id INTO owner FROM users.telegram_link_codes c
    WHERE c.code_hash = link_telegram.code_hash AND c.expires_at > now() FOR UPDATE;
  IF owner IS NULL THEN RETURN QUERY SELECT 'invalid'::text, NULL::uuid; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM users.identities i WHERE i.provider = 'telegram' AND i.subject = link_telegram.subject
      AND i.unlinked_at IS NULL AND i.principal_id <> owner) THEN
    RETURN QUERY SELECT 'taken'::text, NULL::uuid; RETURN;
  END IF;
  DELETE FROM users.telegram_link_codes c WHERE c.principal_id = owner;
  UPDATE users.identities i SET unlinked_at = now()
    WHERE i.principal_id = owner AND i.provider = 'telegram' AND i.unlinked_at IS NULL;
  INSERT INTO users.identities (principal_id, provider, subject, chat_id_encrypted)
    VALUES (owner, 'telegram', link_telegram.subject, link_telegram.chat_id_encrypted);
  RETURN QUERY SELECT 'linked'::text, owner;
END $$;
GRANT EXECUTE ON FUNCTION users.link_telegram(bytea, text, bytea) TO api;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `DROP FUNCTION users.link_telegram(bytea, text, bytea);
DROP POLICY definer_telegram_update ON users.identities;
DROP POLICY definer_telegram_insert ON users.identities;
DROP TABLE users.telegram_link_codes;`,
  );
}

export default { up, down } satisfies Migration;
