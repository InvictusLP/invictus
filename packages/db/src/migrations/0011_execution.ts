import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Operations with the grant that made them, their subjects, steps and signed attempts, nonces taken at confirm,
// reservations and fee charges (ADR-0114, ADR-0117, ADR-0142). Kinds and statuses are the web contract's.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE execution.operations (                             -- api; RLS (ADR-0117)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  public_id    text NOT NULL UNIQUE DEFAULT types.new_public_id(),
  principal_id uuid NOT NULL,
  wallet_id    uuid NOT NULL,
  grant_id     uuid,                                          -- NULL when the user did it in a session
  kind         text NOT NULL CHECK (kind IN ('zap', 'create-position', 'add', 'remove', 'close', 'claim-fees',
                 'rebalance', 'swap', 'limit-order', 'cancel-order', 'create-pool', 'send', 'transfer',
                 'distribute', 'consolidate', 'bridge', 'revoke')),
  chain_no     smallint REFERENCES network.chains,            -- NULL for an operation with no transaction
  status       text NOT NULL CHECK (status IN ('review', 'expired', 'abandoned', 'submitted', 'pending',
                 'confirmed', 'finalized', 'failed', 'dropped')),
  summary      text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 200),
  request      types.payload NOT NULL,                        -- the input as asked: subjects, amounts, range
  review       types.payload,                                 -- the review as shown (FR-040)
  review_hash  types.bytes32,                                 -- of the review the server built
  confirmed_review_hash types.bytes32,                        -- of the review the user confirmed
  error        types.doc,                                     -- code and message when failed or dropped
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  built_at     timestamptz,
  confirmed_at timestamptz,
  finished_at  timestamptz,
  UNIQUE (id, principal_id),
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id),
  FOREIGN KEY (grant_id, principal_id) REFERENCES wallet.grants (id, principal_id),
  CHECK (confirmed_review_hash IS NULL OR confirmed_review_hash = review_hash)
);
CREATE INDEX ON execution.operations (grant_id, principal_id);
CREATE INDEX ON execution.operations (wallet_id, principal_id);
CREATE INDEX ON execution.operations (principal_id, created_at DESC);

ALTER TABLE users.step_ups ADD CONSTRAINT step_ups_operation_fkey
  FOREIGN KEY (operation_id, principal_id) REFERENCES execution.operations (id, principal_id);

CREATE TABLE execution.operation_subjects (                     -- api; what an operation is about
  operation_id uuid,
  principal_id uuid NOT NULL,
  kind         text CHECK (kind IN ('pool', 'position', 'wallet', 'token', 'operation', 'account')),
  ref          text CHECK (char_length(ref) BETWEEN 1 AND 200),
  PRIMARY KEY (operation_id, kind, ref),
  FOREIGN KEY (operation_id, principal_id) REFERENCES execution.operations (id, principal_id)
);
CREATE INDEX ON execution.operation_subjects (principal_id, kind, ref, operation_id);

CREATE TABLE execution.steps (                                  -- api, worker; RLS; sent one after another
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  seq          smallint NOT NULL,
  idx          smallint NOT NULL CHECK (idx >= 0),            -- the contract's index
  send_after   smallint CHECK (send_after < idx),             -- the step it waits for
  chain_no     smallint NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('approve', 'wrap', 'swap', 'mint', 'withdraw', 'collect', 'order',
                 'fee', 'transfer', 'revoke')),
  status       text NOT NULL CHECK (status IN ('waiting', 'signed', 'pending', 'done', 'failed')),
  call         types.payload NOT NULL,                        -- decoded: target, function, arguments, value
  UNIQUE (operation_id, seq),
  UNIQUE (operation_id, idx),
  UNIQUE (id, principal_id),
  FOREIGN KEY (operation_id, principal_id) REFERENCES execution.operations (id, principal_id)
);

CREATE TABLE execution.attempts (                               -- api, worker; RLS; one signed transaction
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id      uuid NOT NULL,
  step_id           uuid NOT NULL,
  chain_no          smallint NOT NULL,
  format            text NOT NULL CHECK (format IN ('evm-tx', 'evm-request', 'evm-typed-data', 'solana-tx')),
  cause             text NOT NULL CHECK (cause IN ('first', 'speed-up', 'cancel', 'resign')),
  nonce             bigint,                                   -- NULL on Solana
  blockhash         types.bytes32,                            -- Solana, taken at confirm
  valid_until       bigint,                                   -- Solana lastValidBlockHeight
  sign_by           timestamptz NOT NULL,
  unsigned_hash     types.bytes32,
  signed_bytes      bytea NOT NULL,                           -- stored before the first broadcast
  signed_bytes_hash bytea GENERATED ALWAYS AS (sha256(signed_bytes)) STORED,
  tx_hash           types.hash NOT NULL,
  private           boolean NOT NULL,                         -- sent through a private path (FR-051)
  outcome           text CHECK (outcome IN ('included', 'failed', 'dropped', 'replaced')),
  included_block    bigint,
  replaces_id       uuid,
  first_sent_at     timestamptz,
  UNIQUE (chain_no, tx_hash),
  UNIQUE (step_id, signed_bytes_hash),                        -- a resubmitted transaction is the same attempt
  UNIQUE (id, principal_id),
  FOREIGN KEY (step_id, principal_id) REFERENCES execution.steps (id, principal_id),
  FOREIGN KEY (replaces_id, principal_id) REFERENCES execution.attempts (id, principal_id),
  CHECK ((cause = 'first') = (replaces_id IS NULL)),
  CHECK (format <> 'solana-tx' OR nonce IS NULL),
  CHECK (format = 'solana-tx' OR blockhash IS NULL)
);
CREATE INDEX ON execution.attempts (replaces_id, principal_id);
CREATE INDEX ON execution.attempts (step_id, principal_id);

CREATE TABLE execution.nonces (                                 -- api; RLS; locked FOR UPDATE at confirm (ADR-0114)
  wallet_id    uuid,
  chain_no     smallint,
  principal_id uuid NOT NULL,
  next_nonce   bigint NOT NULL CHECK (next_nonce >= 0),
  locked_by_operation_id uuid,                                -- wallet_busy for any other open operation
  locked_until timestamptz,
  PRIMARY KEY (wallet_id, chain_no),
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id),
  FOREIGN KEY (locked_by_operation_id, principal_id) REFERENCES execution.operations (id, principal_id),
  CHECK ((locked_by_operation_id IS NULL) = (locked_until IS NULL))
);
CREATE INDEX ON execution.nonces (locked_by_operation_id, principal_id);

CREATE TABLE execution.reservations (                           -- api; RLS; released at a final status (ADR-0056)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  wallet_id    uuid NOT NULL,
  token_id     bigint NOT NULL REFERENCES asset.tokens,
  amount       types.uint256 NOT NULL,
  released_at  timestamptz,
  FOREIGN KEY (operation_id, principal_id) REFERENCES execution.operations (id, principal_id),
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id)
);
CREATE INDEX ON execution.reservations (token_id);
CREATE INDEX ON execution.reservations (wallet_id, token_id) WHERE released_at IS NULL;
CREATE INDEX ON execution.reservations (operation_id);

CREATE TABLE execution.fee_charges (                            -- api, worker; RLS (ADR-0142, ADR-0186)
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id     uuid NOT NULL,
  operation_id     uuid NOT NULL,
  fee_kind         text NOT NULL CHECK (fee_kind IN ('swap', 'platform', 'performance')),
  token_id         bigint NOT NULL REFERENCES asset.tokens,
  amount           types.uint256 NOT NULL,
  value_usd        numeric,
  rate_bps         types.bps NOT NULL,                        -- the rate applied, copied from the schedule
  schedule_starts_at timestamptz NOT NULL,                      -- which fee schedule it came from
  route            text,
  category         text CHECK (category IN ('pegged', 'high', 'mid', 'low', 'micro', 'fresh')), -- frozen at review
  provider         text,
  provider_fee_bps types.bps,                                 -- the provider's own fee, inside the rate
  asked_bps        types.bps,                                 -- what INVICTUS asked the provider for
  collection       text NOT NULL CHECK (collection IN ('integrator', 'batched_transfer', 'fee_step', 'automation')),
  tx_hash          types.hash,
  charged_at       timestamptz,                               -- NULL until its step is confirmed
  declined_at      timestamptz,                               -- a linked wallet declined the fee step
  UNIQUE (operation_id, fee_kind),
  FOREIGN KEY (operation_id, principal_id) REFERENCES execution.operations (id, principal_id),
  CHECK (charged_at IS NULL OR declined_at IS NULL)
);
CREATE INDEX ON execution.fee_charges (token_id);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE execution.fee_charges, execution.reservations, execution.nonces, execution.attempts, execution.steps,
  execution.operation_subjects;
ALTER TABLE users.step_ups DROP CONSTRAINT step_ups_operation_fkey;
DROP TABLE execution.operations;
`,
  );
}

export default { up, down } satisfies Migration;
