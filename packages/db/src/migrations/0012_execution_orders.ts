import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Policies and one-shot orders that act through the user's signature or a grant (ADR-0167), copy trading
// (ADR-0176), and the configuration a maintainer versions: fee schedules, exemptions and action flags (ADR-0118). The
// fee address lives in committed config, not here (owner, 2026-10-26).
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE execution.automations (                            -- api; RLS (ADR-0167)
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id   uuid NOT NULL,
  grant_id       uuid NOT NULL,                               -- holds the wallet, the caps and the consent
  holding_id     uuid,                                        -- the position it looks after, when it has one
  kind           text NOT NULL CHECK (kind IN ('rebalance', 'compound', 'exit', 'reshape', 'collect')),
  trigger        types.doc NOT NULL,                          -- when: out of range for n minutes, price, schedule
  action         types.doc NOT NULL,                          -- what: new width, exit asset, slippage
  schema_version smallint NOT NULL,
  enabled_at     timestamptz NOT NULL DEFAULT now(),
  disabled_at    timestamptz,
  revision       bigint NOT NULL DEFAULT 0,
  FOREIGN KEY (grant_id, principal_id) REFERENCES wallet.grants (id, principal_id),
  FOREIGN KEY (holding_id, principal_id) REFERENCES portfolio.holdings (id, principal_id)
);
CREATE INDEX ON execution.automations (grant_id, principal_id);
CREATE INDEX ON execution.automations (holding_id, principal_id);
CREATE INDEX ON execution.automations (principal_id);

CREATE TABLE execution.orders (                                 -- api, worker; RLS; one-shot orders (FR-029)
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id    uuid NOT NULL,
  wallet_id       uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('take_profit', 'stop_loss', 'limit_open')),
  mode            text NOT NULL CHECK (mode IN ('auto', 'confirm')), -- auto through a grant; confirm: the user signs
  grant_id        uuid,
  holding_id      uuid,                                       -- the position a take profit or stop loss closes
  pool_id         bigint NOT NULL REFERENCES market.pools,    -- whose price is watched
  trigger_price   numeric NOT NULL CHECK (trigger_price > 0), -- typed: read on every price change of the pool
  direction       text NOT NULL CHECK (direction IN ('above', 'below')),
  price_basis     text NOT NULL CHECK (price_basis IN ('pool', 'usd')),
  fraction_bps    types.bps CHECK (fraction_bps > 0),         -- how much of the position is closed
  amount          types.uint256 CHECK (amount > 0),           -- what a limit_open puts in
  amount_token_id bigint REFERENCES asset.tokens,
  condition       types.doc NOT NULL DEFAULT '{}',            -- held for n blocks, short TWAP, PnL percent
  action          types.doc NOT NULL DEFAULT '{}',            -- exit asset, slippage, the range of a limit_open
  schema_version  smallint NOT NULL,
  oco_group       uuid,                                       -- one fill cancels the rest of the group
  status          text NOT NULL DEFAULT 'armed'
                    CHECK (status IN ('armed', 'triggered', 'filled', 'failed', 'cancelled', 'expired')),
  status_reason   text,                                       -- position_closed, grant_revoked, oco_filled, ...
  operation_id    uuid,                                       -- the operation made when it triggered
  expires_at      timestamptz NOT NULL,                       -- never after its grant's; claimed only before it
  created_at      timestamptz NOT NULL DEFAULT now(),
  triggered_at    timestamptz,
  finished_at     timestamptz,
  revision        bigint NOT NULL DEFAULT 0,
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id),
  FOREIGN KEY (grant_id, principal_id) REFERENCES wallet.grants (id, principal_id),
  FOREIGN KEY (holding_id, principal_id) REFERENCES portfolio.holdings (id, principal_id),
  FOREIGN KEY (operation_id, principal_id) REFERENCES execution.operations (id, principal_id),
  CHECK ((mode = 'auto') = (grant_id IS NOT NULL)),
  CHECK (CASE kind
    WHEN 'limit_open' THEN amount IS NOT NULL AND amount_token_id IS NOT NULL AND holding_id IS NULL
      AND fraction_bps IS NULL
    ELSE holding_id IS NOT NULL AND fraction_bps IS NOT NULL AND amount IS NULL AND amount_token_id IS NULL
  END),
  CHECK (oco_group IS NULL OR kind <> 'limit_open'),
  CHECK (expires_at > created_at),
  CHECK (status IN ('armed', 'cancelled', 'expired') OR (triggered_at IS NOT NULL AND operation_id IS NOT NULL)),
  CHECK ((status IN ('failed', 'cancelled', 'expired')) = (status_reason IS NOT NULL)),
  CHECK ((status IN ('filled', 'failed', 'cancelled', 'expired')) = (finished_at IS NOT NULL))
);
CREATE INDEX ON execution.orders (amount_token_id);
CREATE INDEX ON execution.orders (grant_id, principal_id);
CREATE INDEX ON execution.orders (operation_id, principal_id);
CREATE INDEX ON execution.orders (wallet_id, principal_id);
CREATE INDEX ON execution.orders (pool_id, direction, trigger_price) WHERE status = 'armed'; -- the evaluator
CREATE INDEX ON execution.orders (principal_id, status, created_at DESC);                    -- the Orders tab
CREATE INDEX ON execution.orders (expires_at) WHERE status = 'armed';                        -- the sweeper
CREATE INDEX ON execution.orders (oco_group) WHERE oco_group IS NOT NULL;
CREATE INDEX ON execution.orders (holding_id) WHERE status = 'armed';  -- cancelled when the position closes

CREATE FUNCTION execution.check_order() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE g wallet.grants; holding_pool bigint; holding_wallet uuid;
BEGIN
  IF NEW.grant_id IS NOT NULL AND NEW.status = 'armed' THEN
    SELECT * INTO g FROM wallet.grants WHERE id = NEW.grant_id;
    IF g.revoked_at IS NOT NULL OR NOT ('transact' = ANY (g.scopes)) OR g.wallet_id <> NEW.wallet_id THEN
      RAISE EXCEPTION 'order needs a live grant that may transact with its wallet' USING ERRCODE = 'check_violation';
    END IF;
    IF g.expires_at IS NOT NULL AND NEW.expires_at > g.expires_at THEN
      RAISE EXCEPTION 'order outlives its grant' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.holding_id IS NOT NULL THEN
    SELECT p.pool_id, h.wallet_id INTO holding_pool, holding_wallet
      FROM portfolio.holdings h JOIN market.positions p USING (position_id) WHERE h.id = NEW.holding_id;
    IF holding_pool <> NEW.pool_id THEN
      RAISE EXCEPTION 'order watches another pool than its position' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'armed' AND holding_wallet <> NEW.wallet_id THEN
      RAISE EXCEPTION 'order closes a position held by another wallet' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.oco_group IS NOT NULL AND EXISTS (SELECT 1 FROM execution.orders o WHERE o.oco_group = NEW.oco_group
      AND o.id <> NEW.id AND o.holding_id IS DISTINCT FROM NEW.holding_id) THEN
    RAISE EXCEPTION 'orders of one OCO group close one position' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER order_rules AFTER INSERT OR UPDATE ON execution.orders
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION execution.check_order();

CREATE TABLE execution.copy_subscriptions (                    -- api; RLS; a follower copies one trader
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id     uuid NOT NULL,                             -- the follower
  trader_id        uuid NOT NULL REFERENCES social.traders,
  wallet_id        uuid NOT NULL,
  mode             text NOT NULL CHECK (mode IN ('auto', 'confirm')),
  grant_id         uuid,                                      -- auto: may transact with the wallet, with caps
  sizing           text NOT NULL CHECK (sizing IN ('ratio', 'fixed_usd')),
  sizing_value     numeric NOT NULL CHECK (sizing_value > 0),
  max_position_usd numeric NOT NULL CHECK (max_position_usd > 0),
  max_total_usd    numeric NOT NULL CHECK (max_total_usd > 0),
  on_close         text NOT NULL CHECK (on_close IN ('follow', 'keep')),
  filters          types.doc NOT NULL DEFAULT '{}',           -- chains, protocols, least pool liquidity, tokens
  execution        types.doc NOT NULL DEFAULT '{}',           -- slippage, largest price move since the trader acted
  schema_version   smallint NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'stopped')),
  status_reason    text,
  consent_id       uuid NOT NULL,                             -- copy-trading risk notice
  started_at       timestamptz NOT NULL DEFAULT now(),
  stopped_at       timestamptz,
  revision         bigint NOT NULL DEFAULT 0,
  UNIQUE (id, principal_id),
  FOREIGN KEY (wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id),
  FOREIGN KEY (grant_id, principal_id) REFERENCES wallet.grants (id, principal_id),
  FOREIGN KEY (consent_id, principal_id) REFERENCES users.consents (id, principal_id),
  CHECK (principal_id <> trader_id),
  CHECK ((mode = 'auto') = (grant_id IS NOT NULL)),
  CHECK (max_position_usd <= max_total_usd),
  CHECK ((status = 'stopped') = (stopped_at IS NOT NULL))
);
CREATE INDEX ON execution.copy_subscriptions (consent_id, principal_id);
CREATE INDEX ON execution.copy_subscriptions (grant_id, principal_id);
CREATE INDEX ON execution.copy_subscriptions (wallet_id, principal_id);
CREATE UNIQUE INDEX ON execution.copy_subscriptions (principal_id, trader_id) WHERE status <> 'stopped';
CREATE INDEX ON execution.copy_subscriptions (trader_id) WHERE status = 'active'; -- fan-out when the trader acts

CREATE FUNCTION execution.check_copy_subscription() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp AS $$
DECLARE g wallet.grants;
BEGIN
  IF NEW.grant_id IS NOT NULL AND NEW.status = 'active' THEN
    SELECT * INTO g FROM wallet.grants WHERE id = NEW.grant_id;
    IF g.revoked_at IS NOT NULL OR NOT ('transact' = ANY (g.scopes)) OR g.wallet_id <> NEW.wallet_id
       OR (g.expires_at IS NOT NULL AND g.expires_at <= now()) THEN
      RAISE EXCEPTION 'copying needs a live grant that may transact with its wallet' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.max_position_usd > g.cap_per_tx_usd THEN
      RAISE EXCEPTION 'a copied position may not exceed the grant''s cap per transaction'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'active' AND NOT EXISTS (SELECT 1 FROM social.traders t WHERE t.principal_id = NEW.trader_id
      AND t.status = 'listed' AND t.copyable) THEN
    RAISE EXCEPTION 'this trader cannot be copied now' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER copy_subscription_rules AFTER INSERT OR UPDATE ON execution.copy_subscriptions
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION execution.check_copy_subscription();

CREATE TABLE execution.copy_actions (                           -- worker; RLS; one decision per follower per action
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id        uuid NOT NULL,
  subscription_id     uuid NOT NULL,
  leader_position_id  bigint NOT NULL REFERENCES market.positions,
  chain_no            smallint NOT NULL,                      -- the trader's event, by value (no FK to a hypertable)
  block_number        bigint NOT NULL,
  tx_index            integer NOT NULL,
  event_index         integer NOT NULL,
  action              text NOT NULL CHECK (action IN ('open', 'add', 'remove', 'close', 'rebalance', 'collect')),
  decision            text NOT NULL CHECK (decision IN ('copied', 'proposed', 'skipped', 'failed')),
  reason              text,                                   -- price_moved, cap_reached, filtered, copy_of_copy, ...
  follower_holding_id uuid,                                   -- the follower's copy of the trader's position
  operation_id        uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, chain_no, block_number, tx_index, event_index), -- a trader action is handled once
  FOREIGN KEY (subscription_id, principal_id) REFERENCES execution.copy_subscriptions (id, principal_id),
  FOREIGN KEY (follower_holding_id, principal_id) REFERENCES portfolio.holdings (id, principal_id),
  FOREIGN KEY (operation_id, principal_id) REFERENCES execution.operations (id, principal_id),
  CHECK ((decision IN ('skipped', 'failed')) = (reason IS NOT NULL)),
  CHECK (decision NOT IN ('copied', 'proposed') OR operation_id IS NOT NULL)
);
CREATE INDEX ON execution.copy_actions (follower_holding_id, principal_id);
CREATE INDEX ON execution.copy_actions (leader_position_id);
CREATE INDEX ON execution.copy_actions (operation_id, principal_id);
CREATE INDEX ON execution.copy_actions (principal_id, created_at DESC);
CREATE INDEX ON execution.copy_actions (subscription_id, leader_position_id);

CREATE TABLE execution.fee_schedules (                          -- console; rates per kind and tier (ADR-0142)
  starts_at      timestamptz PRIMARY KEY,
  data           types.doc NOT NULL,
  schema_version smallint NOT NULL,
  set_by         uuid NOT NULL REFERENCES console.maintainers
);

CREATE TABLE execution.fee_exemptions (                         -- console
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL REFERENCES users.principals,
  fee_kind     text NOT NULL CHECK (fee_kind IN ('swap', 'platform', 'performance')),
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz,
  set_by       uuid NOT NULL REFERENCES console.maintainers,
  CHECK (ends_at IS NULL OR starts_at < ends_at)
);
CREATE INDEX ON execution.fee_exemptions (principal_id, fee_kind);

CREATE TABLE execution.action_flags (                           -- console (ADR-0118): an action offered per deployment
  deployment_id integer REFERENCES dex.deployments,
  action        text,
  enabled       boolean NOT NULL,
  cycle_ref     text NOT NULL,                                -- the recorded mainnet cycle that proves it
  set_by        uuid NOT NULL REFERENCES console.maintainers,
  set_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (deployment_id, action)
);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE execution.action_flags, execution.fee_exemptions, execution.fee_schedules, execution.copy_actions,
  execution.copy_subscriptions, execution.orders, execution.automations;
DROP FUNCTION execution.check_copy_subscription(), execution.check_order();
`,
  );
}

export default { up, down } satisfies Migration;
