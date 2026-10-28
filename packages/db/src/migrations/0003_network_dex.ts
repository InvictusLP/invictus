import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Chains with their finality, explorers, blocks, heads, provider health, cursors, reorgs and upstream usage
// (ADR-0094, ADR-0095); protocols, variants, deployments, contracts by role and hooks (ADR-0099, ADR-0100).
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE network.chains (                                   -- migrate
  chain_no      smallint PRIMARY KEY,
  caip2         text NOT NULL UNIQUE CHECK (caip2 ~ '^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$'),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{2,24}$'),   -- the friendly name in links
  vm            text NOT NULL CHECK (vm IN ('evm', 'svm')),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  confirmations smallint NOT NULL CHECK (confirmations > 0),
  reorg_window  integer NOT NULL CHECK (reorg_window > 0),     -- blocks or slots kept rewindable
  block_time_ms integer CHECK (block_time_ms > 0),
  sign_window_ms integer NOT NULL CHECK (sign_window_ms > 0),  -- how long a built transaction is offered (ToSign.signBy)
  blockhash_margin_slots integer CHECK (blockhash_margin_slots > 0), -- Solana: slots kept before lastValidBlockHeight
  traits        types.doc NOT NULL DEFAULT '{}',               -- l1 fee, pending logs, receipts by block, ...
  enabled       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain_no, vm),                                       -- target of composite FKs that pin the VM
  CHECK (blockhash_margin_slots IS NULL OR vm = 'svm')
);
COMMENT ON COLUMN network.chains.confirmations IS 'display depth only; nothing waits on it (ADR-0113)';

CREATE TABLE network.explorers (                                -- console; several per chain (FR-123)
  chain_no    smallint REFERENCES network.chains,
  name        text,
  rank        smallint NOT NULL,
  tx_url      text NOT NULL,                                  -- pattern with {hash}; only checked patterns are used
  address_url text NOT NULL,
  checked_at  timestamptz,
  PRIMARY KEY (chain_no, name)
);

CREATE TABLE network.blocks (                                   -- indexer; back to finalized minus the reorg window
  chain_no     smallint REFERENCES network.chains,
  block_number bigint CHECK (block_number >= 0),              -- EVM height or Solana slot
  block_hash   types.bytes32 NOT NULL,
  parent_hash  types.bytes32,
  block_time   timestamptz NOT NULL,
  PRIMARY KEY (chain_no, block_number)
);

CREATE TABLE network.heads (                                    -- indexer, worker
  chain_no        smallint PRIMARY KEY REFERENCES network.chains,
  latest_block    bigint,                                     -- Solana: processed, confirmed, finalized
  safe_block      bigint,
  finalized_block bigint,
  latest_time     timestamptz,
  gas_price       types.uint256,                              -- base fee plus tip; lamports per CU on Solana
  swap_gas_usd    numeric,                                    -- an ordinary swap, for the status panel (FR-122)
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (finalized_block <= safe_block AND safe_block <= latest_block)
) WITH (fillfactor = 50);

CREATE TABLE network.rpc_health (                               -- worker; internal, not a user choice (GAP-N1)
  chain_no    smallint REFERENCES network.chains,
  provider    text CHECK (provider ~ '^[a-z0-9-]{2,32}$'),
  name        text NOT NULL,
  latency_ms  integer,                                        -- NULL when the last check failed
  checked_at  timestamptz NOT NULL,
  PRIMARY KEY (chain_no, provider)
);

CREATE TABLE network.checkpoints (                              -- indexer, by compare-and-swap (ADR-0094)
  chain_no      smallint REFERENCES network.chains,
  dataset       text CHECK (dataset ~ '^[a-z0-9_.]{1,48}$'),
  scope         text DEFAULT '' CHECK (char_length(scope) <= 64), -- '' for a chain, a pool account on Solana
  cursor_block  bigint NOT NULL DEFAULT -1,
  cursor_hash   types.hash,
  revision      bigint NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_no, dataset, scope)
);

CREATE TABLE network.reorgs (                                   -- indexer; append-only
  reorg_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_no     smallint NOT NULL REFERENCES network.chains,
  from_block   bigint NOT NULL,
  depth        integer NOT NULL CHECK (depth > 0),
  rows_removed bigint NOT NULL,
  detected_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE network.day_blocks (                               -- worker; the block at each UTC day boundary (ADR-0098)
  chain_no     smallint REFERENCES network.chains,
  day          date,
  block_number bigint NOT NULL,
  PRIMARY KEY (chain_no, day)
);

CREATE TABLE network.event_conflicts (                          -- indexer; append-only (NFR-015)
  conflict_id  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_no     smallint NOT NULL REFERENCES network.chains,
  source       text NOT NULL,
  block_number bigint NOT NULL,
  tx_index     integer NOT NULL,
  event_index  integer NOT NULL,
  delivered    types.doc NOT NULL,
  detected_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE network.rpc_usage (                                -- every process; hourly counts (NFR-070)
  bucket         timestamptz NOT NULL CHECK (bucket = date_trunc('hour', bucket, 'UTC')),
  chain_no       smallint REFERENCES network.chains,
  provider       text NOT NULL,
  method         text NOT NULL,
  purpose        text NOT NULL,
  requests       bigint NOT NULL DEFAULT 0,
  errors         bigint NOT NULL DEFAULT 0,
  response_bytes bigint NOT NULL DEFAULT 0,
  compute_units  bigint,
  UNIQUE NULLS NOT DISTINCT (bucket, chain_no, provider, method, purpose)
);

CREATE TABLE dex.protocols (                                    -- migrate, from protocols/ in code
  protocol_id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{2,32}$'),
  name        text NOT NULL,
  website     text
);

CREATE TABLE dex.variants (                                     -- migrate; one per protocol variant
  variant_id     smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  protocol_id    smallint NOT NULL REFERENCES dex.protocols,
  slug           text NOT NULL CHECK (slug ~ '^[a-z0-9-]{2,32}$'),
  vm             text NOT NULL CHECK (vm IN ('evm', 'svm')),
  family         text NOT NULL CHECK (family IN ('reserve', 'tick', 'bin', 'ranged')),
  pool_model     text NOT NULL CHECK (pool_model IN ('contract', 'singleton', 'account')),
  position_model text NOT NULL CHECK (position_model IN ('lp_token', 'nft', 'bin_shares', 'account')),
  fee_kind       text NOT NULL CHECK (fee_kind IN ('fixed', 'mutable', 'dynamic', 'scheduled')), -- the default
  fees_accrue    text NOT NULL CHECK (fees_accrue IN ('claimable', 'in_reserves', 'in_bins')),
  has_hooks      boolean NOT NULL DEFAULT false,
  traits         types.doc NOT NULL DEFAULT '{}',             -- price format, bin id origin, event source, quirks
  capabilities   types.doc NOT NULL DEFAULT '{}',             -- grid, rangeKind, hardMaxBins, binsPerTx, ... (zod)
  proven_at      timestamptz,                                 -- positions proven exact on a chain (ADR-0102)
  UNIQUE (protocol_id, slug),
  UNIQUE (variant_id, vm),
  UNIQUE (variant_id, family, pool_model),                    -- target of pools' composite FK
  UNIQUE (variant_id, position_model),                        -- target of positions' composite FK
  CHECK ((pool_model = 'account') = (vm = 'svm')),
  CHECK (NOT has_hooks OR pool_model = 'singleton')
);

CREATE TABLE dex.deployments (                                  -- migrate (ADR-0100); one variant on one chain
  deployment_id   integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_no        smallint NOT NULL,
  vm              text NOT NULL,
  variant_id      smallint NOT NULL,
  slug            text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9._-]{0,63}$'), -- the deployment part of a pool link
  official_source text NOT NULL,
  status          text NOT NULL DEFAULT 'documented'
                    CHECK (status IN ('documented', 'code_checked', 'identity_checked', 'served', 'retired')),
  UNIQUE (chain_no, variant_id, slug),
  UNIQUE (deployment_id, chain_no, variant_id),               -- target of pools' composite FK
  UNIQUE (deployment_id, vm),
  UNIQUE (deployment_id, chain_no),                           -- target of position events' same-chain FK
  FOREIGN KEY (chain_no, vm) REFERENCES network.chains (chain_no, vm),
  FOREIGN KEY (variant_id, vm) REFERENCES dex.variants (variant_id, vm)
);

CREATE TABLE dex.contracts (                                    -- migrate; the addresses of a deployment by role
  deployment_id     integer,
  role              text CHECK (role IN ('factory', 'pool_manager', 'vault', 'position_manager', 'router',
                      'quoter', 'state_view', 'program', 'gauge_factory', 'voter', 'farm')),
  vm                text NOT NULL,
  address           types.address NOT NULL,
  start_block       bigint,                                   -- creation scans start here (ADR-0101)
  expected_codehash types.bytes32,
  checked_at        timestamptz,
  PRIMARY KEY (deployment_id, role),
  FOREIGN KEY (deployment_id, vm) REFERENCES dex.deployments (deployment_id, vm),
  CHECK (octet_length(address) = CASE vm WHEN 'evm' THEN 20 ELSE 32 END)
);

CREATE TABLE dex.hooks (                                        -- indexer, console (review)
  hook_id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deployment_id integer NOT NULL REFERENCES dex.deployments,
  address       types.address NOT NULL,
  permissions   integer NOT NULL,                             -- v4: low bits of the address; Infinity: a bitmap
  returns_delta boolean NOT NULL,                             -- valued by simulation when true
  review        text NOT NULL DEFAULT 'unchecked' CHECK (review IN ('unchecked', 'allowed', 'blocked')),
  findings      types.doc NOT NULL DEFAULT '{}',
  reviewed_at   timestamptz,
  UNIQUE (deployment_id, address),
  UNIQUE (hook_id, deployment_id)                             -- target of pools' hook FK
);

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON network.reorgs
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON network.event_conflicts
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE dex.hooks, dex.contracts, dex.deployments, dex.variants, dex.protocols;
DROP TABLE network.rpc_usage, network.event_conflicts, network.day_blocks, network.reorgs, network.checkpoints,
  network.rpc_health, network.heads, network.blocks, network.explorers, network.chains;
`,
  );
}

export default { up, down } satisfies Migration;
