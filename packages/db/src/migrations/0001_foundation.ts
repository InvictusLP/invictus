import { type Kysely, sql } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Extensions, the schemas of every domain, the shared types and the append-only guard. The extensions need a
// superuser or the database owner, so they run before the role switch; everything else is owned by migrator. Down
// keeps the extensions: they belong to the database, and dropping timescaledb breaks every session that loaded it.
export const SCHEMAS = [
  'network',
  'dex',
  'asset',
  'market',
  'console',
  'users',
  'wallet',
  'settings',
  'portfolio',
  'social',
  'execution',
  'alert',
  'reward',
  'compliance',
  'system',
  'content',
  'audit',
] as const;

async function up(db: Kysely<unknown>): Promise<void> {
  await sql.raw('CREATE EXTENSION IF NOT EXISTS timescaledb; CREATE EXTENSION IF NOT EXISTS pg_trgm;').execute(db);
  await asMigrator(
    db,
    `
CREATE SCHEMA types;
${SCHEMAS.map((s) => `CREATE SCHEMA ${s};`).join('\n')}
-- PUBLIC executes no function this role creates (deny by default).
ALTER DEFAULT PRIVILEGES FOR ROLE migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Amounts in base units (ADR-0024), rates, addresses and hashes as length-checked bytes, documents with a size cap.
CREATE DOMAIN types.uint256 AS numeric CHECK (VALUE >= 0 AND VALUE < 2::numeric ^ 256 AND VALUE = trunc(VALUE));
CREATE DOMAIN types.int256 AS numeric
  CHECK (VALUE >= -(2::numeric ^ 255) AND VALUE < 2::numeric ^ 255 AND VALUE = trunc(VALUE));
CREATE DOMAIN types.address AS bytea CHECK (octet_length(VALUE) IN (20, 32));   -- EVM 20, Solana 32
CREATE DOMAIN types.bytes32 AS bytea CHECK (octet_length(VALUE) = 32);
CREATE DOMAIN types.hash AS bytea CHECK (octet_length(VALUE) IN (32, 64));      -- EVM hash, Solana signature
CREATE DOMAIN types.bps AS integer CHECK (VALUE BETWEEN 0 AND 10000);
CREATE DOMAIN types.ppb AS bigint CHECK (VALUE BETWEEN 0 AND 1000000000);       -- exact for 1e6 and 1e9 denominators
CREATE DOMAIN types.doc AS jsonb CHECK (jsonb_typeof(VALUE) = 'object' AND pg_column_size(VALUE) <= 16384);
CREATE DOMAIN types.payload AS jsonb CHECK (jsonb_typeof(VALUE) = 'object' AND pg_column_size(VALUE) <= 262144);

-- A random public id: no internal id leaves the API (ADR-0083). 22 URL-safe characters from 16 random bytes.
CREATE FUNCTION types.new_public_id() RETURNS text LANGUAGE sql VOLATILE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp AS
  $$ SELECT translate(encode(uuid_send(gen_random_uuid()), 'base64'), '+/=', '-_') $$;

-- Append-only tables refuse UPDATE and DELETE; retention drops chunks and erasure runs as the owner.
CREATE FUNCTION types.reject_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP FUNCTION types.reject_change(), types.new_public_id();
DROP DOMAIN types.uint256, types.int256, types.address, types.bytes32, types.hash, types.bps, types.ppb, types.doc,
  types.payload;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
${[...SCHEMAS]
  .reverse()
  .map((s) => `DROP SCHEMA ${s};`)
  .join('\n')}
DROP SCHEMA types;
`,
  );
}

export default { up, down } satisfies Migration;
