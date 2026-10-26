import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// users: principals, identities, own revocable sessions (owner, 2026-10-26), consents, step-ups, data requests, the
// access gate and reserved handles; wallet: wallets and the grants for automations, API keys and agents; settings: the
// user's preferences and lists; social.shares, the frozen cards a user shares (ADR-0037, ADR-0083).
// Every table of user data carries principal_id; a child references its parent by (parent_id, principal_id).
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE users.principals (                               -- api; RLS on id
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  privy_user_id       text UNIQUE,                            -- NULL after erasure
  username            text CHECK (username ~ '^[a-z0-9_]{3,20}$'),
  username_set_at     timestamptz,
  referral_code       text CHECK (referral_code ~ '^[A-Za-z0-9]{3,24}$'), -- ADR-0143
  code_set_at         timestamptz,
  public_id           text NOT NULL UNIQUE DEFAULT substr(md5(gen_random_uuid()::text), 1, 8)
                        CHECK (public_id ~ '^[0-9a-f]{8}$'),  -- pseudonym on the leaderboard
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed', 'erased')),
  leaderboard_opt_out boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  closed_at           timestamptz,
  erased_at           timestamptz,
  CHECK ((username IS NULL) = (username_set_at IS NULL)),
  CHECK ((referral_code IS NULL) = (code_set_at IS NULL))
);
CREATE UNIQUE INDEX ON users.principals (lower(username));
CREATE UNIQUE INDEX ON users.principals (lower(referral_code));

CREATE TABLE users.reserved_handles (                         -- console; names kept for INVICTUS, in any case
  name     text PRIMARY KEY CHECK (name = lower(name)),
  kind     text NOT NULL CHECK (kind IN ('username', 'code', 'both')),
  added_by uuid REFERENCES console.maintainers                -- NULL for the names seeded by migration
);

CREATE TABLE users.identities (                               -- api; RLS
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL REFERENCES users.principals,
  provider     text NOT NULL CHECK (provider IN ('google', 'telegram', 'wallet')),
  subject      text NOT NULL,                                 -- Privy's id of the account; Telegram: an HMAC
  chat_id_encrypted bytea,                                    -- Telegram chat id, AES-256-GCM (ADR-0041)
  linked_at    timestamptz NOT NULL DEFAULT now(),
  unlinked_at  timestamptz,
  CHECK (provider = 'telegram' OR chat_id_encrypted IS NULL)
);
CREATE INDEX ON users.identities (principal_id);
CREATE UNIQUE INDEX ON users.identities (provider, subject) WHERE unlinked_at IS NULL;

CREATE TABLE users.sessions (                                 -- api; RLS; own opaque sessions, revoked per device
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id     uuid NOT NULL REFERENCES users.principals,
  public_id        text NOT NULL UNIQUE DEFAULT types.new_public_id(),
  token_hash       bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32), -- the token is only compared
  privy_session_id text UNIQUE,
  device           text CHECK (char_length(device) <= 120),
  region           text CHECK (char_length(region) <= 80),
  ip_first_id      bigint,                                    -- audit.ips row, by value: IPs expire after 90 days
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_active_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at       timestamptz
);
CREATE INDEX ON users.sessions (principal_id, last_active_at DESC);

CREATE TABLE settings.preferences (                              -- api; RLS; one document per principal (FR-092)
  principal_id   uuid PRIMARY KEY REFERENCES users.principals,
  data           types.doc NOT NULL DEFAULT '{}',             -- only what the user changed; zod: Settings
  schema_version smallint NOT NULL,
  revision       bigint NOT NULL DEFAULT 0,                   -- optimistic locking (ADR-0056)
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users.consents (                                 -- api; RLS
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL REFERENCES users.principals,
  kind         text NOT NULL CHECK (kind IN ('terms', 'risk', 'automation', 'agent', 'public_profile',
                 'copy_trading')),                            -- terms and risk are required (system.settings)
  text_version text NOT NULL CHECK (char_length(text_version) <= 32),
  given_at     timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  UNIQUE (id, principal_id)
);
CREATE INDEX ON users.consents (principal_id, kind);

CREATE TABLE wallet.wallets (                                  -- api; RLS (FR-085)
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id    uuid NOT NULL REFERENCES users.principals,
  vm              text NOT NULL CHECK (vm IN ('evm', 'svm')),
  address         types.address NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('embedded', 'linked', 'imported', 'watch')),
  origin          text CHECK (origin IN ('created', 'imported', 'linked')),
  privy_wallet_id text UNIQUE,
  label           text CHECK (char_length(label) <= 40),
  created_at      timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  UNIQUE (id, principal_id),
  UNIQUE (id, principal_id, kind),                            -- lets a reference demand a signing wallet
  CHECK (octet_length(address) = CASE vm WHEN 'evm' THEN 20 ELSE 32 END),
  CHECK ((kind = 'watch') = (origin IS NULL))
);
CREATE UNIQUE INDEX ON wallet.wallets (principal_id, vm, address) WHERE removed_at IS NULL;
CREATE INDEX ON wallet.wallets (vm, address) WHERE removed_at IS NULL;
-- A signing address belongs to one principal.
CREATE UNIQUE INDEX ON wallet.wallets (vm, address) WHERE removed_at IS NULL AND kind <> 'watch';

-- At most five signing wallets per principal and family; the principal's row serialises concurrent creations.
CREATE FUNCTION wallet.check_wallet_count() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.kind <> 'watch' AND NEW.removed_at IS NULL THEN
    PERFORM 1 FROM users.principals WHERE id = NEW.principal_id FOR UPDATE;
    IF (SELECT count(*) FROM wallet.wallets WHERE principal_id = NEW.principal_id AND vm = NEW.vm
        AND kind <> 'watch' AND removed_at IS NULL AND id <> NEW.id) >= 5 THEN
      RAISE EXCEPTION 'at most five wallets per family' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_count BEFORE INSERT OR UPDATE OF removed_at, kind, vm ON wallet.wallets
  FOR EACH ROW EXECUTE FUNCTION wallet.check_wallet_count();

-- What the indexer follows, with no account id: it reads this view and never wallet.wallets.
CREATE VIEW wallet.tracked_addresses AS
  SELECT vm, address, count(*) AS holders FROM wallet.wallets WHERE removed_at IS NULL GROUP BY vm, address;

CREATE TABLE wallet.grants (                                   -- api; RLS; who may act for the principal
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id    uuid NOT NULL REFERENCES users.principals,
  kind            text NOT NULL CHECK (kind IN ('automation', 'api_key', 'agent')),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  scopes          text[] NOT NULL CHECK (cardinality(scopes) > 0), -- read, alerts.write, prepare, transact, ...
  wallet_id       uuid,                                       -- the wallet a transacting grant signs with
  wallet_kind     text,                                       -- a signer acts on embedded wallets only (ADR-0167)
  cap_per_tx_usd  numeric CHECK (cap_per_tx_usd > 0),
  cap_per_day_usd numeric CHECK (cap_per_day_usd > 0),
  policy          types.doc NOT NULL DEFAULT '{}',            -- as approved: pools, actions, the signer's policy
  consent_id      uuid,
  secret_hash     bytea UNIQUE,                               -- api keys only; the key is shown once
  expires_at      timestamptz,
  last_used_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  UNIQUE (id, principal_id),
  FOREIGN KEY (wallet_id, principal_id, wallet_kind) REFERENCES wallet.wallets (id, principal_id, kind),
  FOREIGN KEY (consent_id, principal_id) REFERENCES users.consents (id, principal_id),
  CHECK ((wallet_id IS NULL) = (wallet_kind IS NULL)),
  CHECK (NOT ('transact' = ANY (scopes)) OR wallet_kind = 'embedded'),
  CHECK ((kind = 'api_key') = (secret_hash IS NOT NULL)),
  CHECK (NOT ('transact' = ANY (scopes)) OR (wallet_id IS NOT NULL AND cap_per_tx_usd IS NOT NULL
         AND cap_per_day_usd IS NOT NULL AND consent_id IS NOT NULL))
);
CREATE INDEX ON wallet.grants (consent_id, principal_id);
CREATE INDEX ON wallet.grants (wallet_id, principal_id, wallet_kind);
CREATE INDEX ON wallet.grants (principal_id) WHERE revoked_at IS NULL;

CREATE TABLE users.step_ups (                                 -- api; RLS; kept as a record (ADR-0165)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  public_id    text NOT NULL UNIQUE DEFAULT types.new_public_id(),
  principal_id uuid NOT NULL REFERENCES users.principals,
  action       text NOT NULL CHECK (action IN ('send', 'export-key', 'import-wallet', 'change-signer')),
  operation_id uuid,                                          -- FK added with execution.operations
  wallet_id    uuid,
  digest       types.bytes32 NOT NULL,                        -- what the step-up approves
  challenge    text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  verified_at  timestamptz,
  used_at      timestamptz,
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id),
  CHECK (used_at IS NULL OR verified_at IS NOT NULL)
);
CREATE INDEX ON users.step_ups (operation_id, principal_id);
CREATE INDEX ON users.step_ups (wallet_id, principal_id);
CREATE INDEX ON users.step_ups (principal_id, created_at DESC);

CREATE TABLE settings.liquidity_shapes (                         -- api; RLS; a user's own distribution
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id   uuid NOT NULL REFERENCES users.principals,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  unit           text NOT NULL CHECK (unit IN ('bin', 'tick', 'percent')),
  step           numeric NOT NULL CHECK (step > 0),           -- width of one point: 1 bin, 1 spacing, 0.5 percent
  offsets        integer[] NOT NULL,                          -- from the active price, in steps
  weights_x      smallint[] NOT NULL,                         -- relative weight per point, base token
  weights_y      smallint[] NOT NULL,                         -- relative weight per point, quote token
  created_at     timestamptz NOT NULL DEFAULT now(),
  revision       bigint NOT NULL DEFAULT 0,
  UNIQUE (principal_id, name),
  CHECK (cardinality(offsets) BETWEEN 1 AND 1400),
  CHECK (cardinality(weights_x) = cardinality(offsets) AND cardinality(weights_y) = cardinality(offsets)),
  CHECK (0 <= ALL (weights_x) AND 0 <= ALL (weights_y))
);

CREATE TABLE settings.pair_settings (                            -- api; RLS; a pair's inversion (ADR-0129)
  principal_id uuid REFERENCES users.principals,
  pair_id      bigint REFERENCES market.pairs,
  inverted     boolean NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal_id, pair_id)
);
CREATE INDEX ON settings.pair_settings (pair_id);

CREATE TABLE settings.rpc_endpoints (                            -- api; RLS (FR-094)
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id  uuid NOT NULL REFERENCES users.principals,
  chain_no      smallint NOT NULL REFERENCES network.chains,
  url_encrypted bytea NOT NULL,                               -- AES-256-GCM with the field key
  removed_at    timestamptz
);
CREATE INDEX ON settings.rpc_endpoints (principal_id) WHERE removed_at IS NULL;

CREATE TABLE settings.watchlist (                                -- api; RLS (FR-006)
  principal_id uuid REFERENCES users.principals,
  pool_id      bigint REFERENCES market.pools,
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal_id, pool_id)
);
CREATE INDEX ON settings.watchlist (pool_id);

CREATE TABLE settings.saved_views (                              -- api; RLS (FR-011)
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id   uuid NOT NULL REFERENCES users.principals,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  definition     types.doc NOT NULL,                          -- filters, sort, columns: the list query's own shape
  schema_version smallint NOT NULL,
  revision       bigint NOT NULL DEFAULT 0
);
CREATE INDEX ON settings.saved_views (principal_id);

CREATE TABLE social.shares (                                   -- api; RLS; figures frozen when shared (ADR-0140)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  public_id    text NOT NULL UNIQUE DEFAULT types.new_public_id(), -- the public link carries it
  principal_id uuid NOT NULL REFERENCES users.principals,
  kind         text NOT NULL CHECK (kind IN ('position', 'period', 'portfolio', 'calendar')),
  subject      text NOT NULL,                                 -- position or period
  hide_amounts boolean NOT NULL DEFAULT false,                -- percentages only
  card         types.doc NOT NULL,                            -- no address, account id or email
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz
);
CREATE INDEX ON social.shares (principal_id);

CREATE TABLE users.data_requests (                            -- api, worker; RLS (FR-095)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL REFERENCES users.principals,
  kind         text NOT NULL CHECK (kind IN ('personal_data', 'erasure', 'csv_positions', 'csv_transactions',
                 'csv_results')),
  status       text NOT NULL CHECK (status IN ('requested', 'verified', 'running', 'done', 'failed')),
  params       types.doc NOT NULL DEFAULT '{}',               -- period, wallets, format
  file_key     text,                                          -- in object storage; also sent as a Telegram file
  rows         integer CHECK (rows BETWEEN 0 AND 100000),     -- ADR-0072
  requested_at timestamptz NOT NULL DEFAULT now(),
  verified_at  timestamptz,
  done_at      timestamptz,
  expires_at   timestamptz,                                   -- the file is deleted then
  CHECK (kind = 'erasure' OR status <> 'done' OR file_key IS NOT NULL)
);
CREATE INDEX ON users.data_requests (principal_id, requested_at DESC);

CREATE TABLE users.invitations (                              -- console (FR-110)
  code_hash  bytea PRIMARY KEY CHECK (octet_length(code_hash) = 32), -- only compared (ADR-0041)
  created_by uuid NOT NULL REFERENCES console.maintainers,
  expires_at timestamptz,
  used_by    uuid UNIQUE REFERENCES users.principals,
  used_at    timestamptz,
  revoked_at timestamptz,
  CHECK ((used_by IS NULL) = (used_at IS NULL))
);

CREATE TABLE users.access_rules (                             -- console (FR-110)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  effect       text NOT NULL CHECK (effect IN ('allow', 'ban')),
  subject_kind text NOT NULL CHECK (subject_kind IN ('principal', 'identity', 'address')),
  subject      text NOT NULL,
  reason       text,
  created_by   uuid NOT NULL REFERENCES console.maintainers,
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz
);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE users.access_rules, users.invitations, users.data_requests, social.shares, settings.saved_views,
  settings.watchlist, settings.rpc_endpoints, settings.pair_settings, settings.liquidity_shapes, users.step_ups,
  wallet.grants;
DROP VIEW wallet.tracked_addresses;
DROP TABLE wallet.wallets, users.consents, settings.preferences, users.sessions, users.identities,
  users.reserved_handles, users.principals;
DROP FUNCTION wallet.check_wallet_count();
`,
  );
}

export default { up, down } satisfies Migration;
