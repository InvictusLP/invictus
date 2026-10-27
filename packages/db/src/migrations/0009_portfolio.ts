import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Balances, transfers, approvals, holdings of onchain positions, the ledger, replays, daily results and totals per
// chain (ADR-0098, ADR-0146). A NULL chain_no is the all-chains rollup row.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE portfolio.balances (                               -- worker: one Multicall per chain for online wallets
  wallet_id    uuid,
  token_id     bigint REFERENCES asset.tokens,
  principal_id uuid NOT NULL,
  amount       types.uint256 NOT NULL,
  block_number bigint NOT NULL,
  observed_at  timestamptz NOT NULL,
  PRIMARY KEY (wallet_id, token_id),
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id)
);
CREATE INDEX ON portfolio.balances (token_id);

CREATE TABLE portfolio.transfers (                              -- indexer, worker (FR-088, FR-102)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL,
  wallet_id    uuid NOT NULL,
  token_id     bigint NOT NULL REFERENCES asset.tokens,
  direction    text NOT NULL CHECK (direction IN ('in', 'out')),
  amount       types.uint256 NOT NULL,
  counterparty types.address,
  chain_no     smallint NOT NULL,
  block_number bigint NOT NULL,
  tx_hash      types.hash NOT NULL,
  event_index  integer NOT NULL,
  occurred_at  timestamptz NOT NULL,
  UNIQUE (wallet_id, chain_no, tx_hash, event_index),
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id)
);
CREATE INDEX ON portfolio.transfers (token_id);
CREATE INDEX ON portfolio.transfers (wallet_id, occurred_at DESC);

CREATE TABLE portfolio.approvals (                              -- indexer, worker (FR-049): what may spend a wallet's tokens
  wallet_id    uuid,
  token_id     bigint REFERENCES asset.tokens,
  spender      types.address,                                 -- router, Permit2, position manager; Solana delegate
  principal_id uuid NOT NULL,
  via          text NOT NULL CHECK (via IN ('direct', 'permit2', 'spl-delegate')), -- as the contract spells it
  amount       types.uint256 NOT NULL,                        -- 0 once revoked; the row stays as the record
  expires_at   timestamptz,                                   -- Permit2 allowances expire
  block_number bigint NOT NULL,
  observed_at  timestamptz NOT NULL,
  PRIMARY KEY (wallet_id, token_id, spender, via),
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id),
  CHECK (via = 'permit2' OR expires_at IS NULL)
);
CREATE INDEX ON portfolio.approvals (token_id);

CREATE TABLE portfolio.holdings (                               -- worker; a principal's time with one position
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL,
  wallet_id    uuid NOT NULL,
  position_id  bigint NOT NULL REFERENCES market.positions,   -- the same position across own wallets
  status       text NOT NULL CHECK (status IN ('open', 'closed')),
  opened_at    timestamptz NOT NULL,
  closed_at    timestamptz,
  capital_usd  numeric,                                       -- results, from the ledger; NULL until valued
  exit_usd     numeric,
  fees_usd     numeric,
  rewards_usd  numeric,
  gas_usd      numeric,
  realized_usd numeric,
  net_usd      numeric,
  partial      boolean NOT NULL DEFAULT false,                -- an amount could not be valued in full
  revision     bigint NOT NULL DEFAULT 0,
  UNIQUE (principal_id, position_id, opened_at),
  UNIQUE (id, principal_id),
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX ON portfolio.holdings (wallet_id, principal_id);
CREATE UNIQUE INDEX ON portfolio.holdings (principal_id, position_id) WHERE status = 'open';
CREATE INDEX ON portfolio.holdings (principal_id, closed_at DESC);
CREATE INDEX ON portfolio.holdings (principal_id, status) WHERE status = 'open';
CREATE INDEX ON portfolio.holdings (position_id);              -- who holds a position: valuation, copies

CREATE TABLE portfolio.ledger (                                 -- worker, api; append-only (ADR-0146)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL,
  holding_id   uuid NOT NULL,
  operation_id uuid,                                          -- NULL when the action was taken elsewhere
  kind         text NOT NULL CHECK (kind IN ('open', 'add', 'remove', 'claim', 'close', 'transfer_in',
                 'transfer_out', 'reward', 'gas', 'correction')),
  token_id     bigint NOT NULL REFERENCES asset.tokens,       -- one row per token moved
  amount       types.int256 NOT NULL,                         -- positive into the position, negative out of it
  value_usd    numeric,                                       -- at its block (ADR-0098)
  value_state  text NOT NULL CHECK (value_state IN ('exact', 'stale', 'unavailable', 'disputed')),
  chain_no     smallint NOT NULL,
  block_number bigint,
  tx_hash      types.hash,
  event_index  integer,
  occurred_at  timestamptz NOT NULL,
  corrects_id  uuid,
  note         text,
  UNIQUE (id, principal_id),
  FOREIGN KEY (holding_id, principal_id) REFERENCES portfolio.holdings (id, principal_id),
  FOREIGN KEY (corrects_id, principal_id) REFERENCES portfolio.ledger (id, principal_id),
  CHECK ((kind = 'correction') = (corrects_id IS NOT NULL)),
  CHECK ((value_state = 'unavailable') = (value_usd IS NULL))
);
CREATE UNIQUE INDEX ON portfolio.ledger (holding_id, kind, token_id, tx_hash, event_index) WHERE tx_hash IS NOT NULL;
CREATE INDEX ON portfolio.ledger (corrects_id);
CREATE INDEX ON portfolio.ledger (token_id);
CREATE INDEX ON portfolio.ledger (holding_id, occurred_at);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON portfolio.ledger
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

CREATE TABLE portfolio.replays (                                -- worker, at close and at share time
  holding_id   uuid PRIMARY KEY,
  principal_id uuid NOT NULL,
  prices       numeric[] NOT NULL CHECK (cardinality(prices) BETWEEN 2 AND 96),
  lead         smallint NOT NULL,
  candles      types.doc,                                     -- up to 96 OHLC from candles_htf, 1h, past 7 days
  pnl_usd      numeric[] CHECK (cardinality(pnl_usd) <= 96),
  range_low    numeric,
  range_high   numeric,
  as_of        timestamptz,
  FOREIGN KEY (holding_id, principal_id) REFERENCES portfolio.holdings (id, principal_id)
);

CREATE TABLE portfolio.days (                                   -- worker; a cache rebuilt from the ledger (FR-069)
  principal_id  uuid NOT NULL REFERENCES users.principals,
  chain_no      smallint REFERENCES network.chains,           -- NULL: all chains
  day           date NOT NULL,
  net_worth_usd numeric,
  liquidity_usd numeric,
  realized_usd  numeric,
  profit_usd    numeric,
  loss_usd      numeric,
  fees_usd      numeric,
  volume_usd    numeric,
  closed        integer NOT NULL DEFAULT 0,
  wins          integer NOT NULL DEFAULT 0,
  partial       boolean NOT NULL DEFAULT false,
  UNIQUE NULLS NOT DISTINCT (principal_id, chain_no, day)
);

CREATE TABLE portfolio.totals (                                 -- worker, the ledger job on each close
  principal_id uuid NOT NULL REFERENCES users.principals,
  chain_no     smallint REFERENCES network.chains,            -- NULL: all chains
  capital_usd  numeric,
  realized_usd numeric,
  net_usd      numeric,
  fees_usd     numeric,
  volume_usd   numeric,
  closed       integer NOT NULL DEFAULT 0,
  wins         integer NOT NULL DEFAULT 0,
  partial      boolean NOT NULL DEFAULT false,
  as_of        timestamptz NOT NULL,
  UNIQUE NULLS NOT DISTINCT (principal_id, chain_no)
);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE portfolio.totals, portfolio.days, portfolio.replays, portfolio.ledger, portfolio.holdings,
  portfolio.approvals, portfolio.transfers, portfolio.balances;
`,
  );
}

export default { up, down } satisfies Migration;
