import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

const ALERT_KINDS = `'out-of-range', 'back-in-range', 'near-edge', 'fees-ready', 'value-moved', 'closed-elsewhere',
  'price-level', 'price-move', 'pool-metric', 'new-pool', 'token-change', 'transaction', 'funds-moved', 'new-login',
  'key-export', 'source-stale'`;

// Alert rules on a subject, the inbox and Telegram deliveries (ADR-0149); versioned reward programs, referral
// overrides, totals, entries, referrals to two levels, quests, claims, treasury and the points leaderboard (ADR-0143,
// ADR-0144, ADR-0187).
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    String.raw`
CREATE TABLE alert.rules (                                      -- api; RLS (FR-100-FR-103)
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  public_id      text NOT NULL UNIQUE DEFAULT types.new_public_id(),
  principal_id   uuid NOT NULL REFERENCES users.principals,
  kind           text NOT NULL CHECK (kind IN (${ALERT_KINDS})),
  subject        text CHECK (subject ~ '^(pool|position|wallet|token|operation|account):[^\s]{1,200}$'), -- NULL: account
  condition      types.doc NOT NULL,                          -- threshold, window, direction
  delivery       types.doc NOT NULL DEFAULT '{}',             -- channels, cooldown, quiet hours, digest
  schema_version smallint NOT NULL,
  enabled        boolean NOT NULL DEFAULT true,
  muted_until    timestamptz,
  last_fired_at  timestamptz,
  revision       bigint NOT NULL DEFAULT 0,
  UNIQUE (id, principal_id)
);
CREATE INDEX ON alert.rules (subject) WHERE enabled;           -- the evaluator finds rules by what changed
CREATE INDEX ON alert.rules (principal_id);

CREATE TABLE alert.notifications (                              -- worker; RLS; the in-app inbox
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  public_id    text NOT NULL UNIQUE DEFAULT types.new_public_id(),
  principal_id uuid NOT NULL REFERENCES users.principals,
  rule_id      uuid,                                          -- NULL for an account-wide alert from preferences
  kind         text NOT NULL CHECK (kind IN (${ALERT_KINDS}, 'file', 'info')),
  subject      text,
  title        text NOT NULL CHECK (char_length(title) <= 120),
  href         text,
  payload      types.doc NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz,
  UNIQUE (id, principal_id),
  FOREIGN KEY (rule_id, principal_id) REFERENCES alert.rules (id, principal_id)
);
CREATE INDEX ON alert.notifications (rule_id, principal_id);
CREATE INDEX ON alert.notifications (principal_id, created_at DESC);
CREATE INDEX ON alert.notifications (principal_id) WHERE read_at IS NULL;

CREATE TABLE alert.deliveries (                                 -- worker writes; the api serves it to telegram
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id    uuid NOT NULL,
  notification_id uuid NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('telegram')),
  status          text NOT NULL CHECK (status IN ('pending', 'acked', 'failed')),
  message         types.doc NOT NULL DEFAULT '{}',            -- as rendered for the channel
  attempts        smallint NOT NULL DEFAULT 0,
  error           text,                                       -- the bot was blocked, the chat is gone, ...
  acked_at        timestamptz,
  UNIQUE (notification_id, channel),
  FOREIGN KEY (notification_id, principal_id) REFERENCES alert.notifications (id, principal_id)
);
CREATE INDEX ON alert.deliveries (channel, id) WHERE status = 'pending';   -- the telegram app's queue

CREATE TABLE reward.programs (                                  -- console; tiers, referral steps, points, claim minimum
  starts_at      timestamptz PRIMARY KEY,
  data           types.doc NOT NULL,
  schema_version smallint NOT NULL,
  set_by         uuid NOT NULL REFERENCES console.maintainers
);

CREATE TABLE reward.referral_overrides (                        -- console; a beta seat's share for 12 months
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id uuid NOT NULL REFERENCES users.principals,
  share_bps    types.bps NOT NULL,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  reason       text NOT NULL,
  set_by       uuid NOT NULL REFERENCES console.maintainers,
  CHECK (starts_at < ends_at)
);
CREATE INDEX ON reward.referral_overrides (principal_id);

CREATE TABLE reward.totals (                                    -- worker; RLS; stored, never summed per request
  principal_id         uuid PRIMARY KEY REFERENCES users.principals,
  tier                 smallint NOT NULL DEFAULT 1,
  referral_tier        smallint NOT NULL DEFAULT 1,
  lifetime_volume_usd  numeric NOT NULL DEFAULT 0,
  points_trading       numeric NOT NULL DEFAULT 0 CHECK (points_trading = trunc(points_trading)),
  points_referral      numeric NOT NULL DEFAULT 0 CHECK (points_referral = trunc(points_referral)),
  points_quests        numeric NOT NULL DEFAULT 0 CHECK (points_quests = trunc(points_quests)),
  earned_usd           numeric NOT NULL DEFAULT 0,
  saved_usd            numeric NOT NULL DEFAULT 0,
  cashback_usd         numeric NOT NULL DEFAULT 0,            -- unclaimed
  referral_usd         numeric NOT NULL DEFAULT 0,            -- unclaimed
  payout_wallet_id     uuid,
  month_volume_usd     numeric,                               -- the daily 30-day job's figures
  month_fees_usd       numeric,
  month_position_ends  integer,
  referral_volume_usd  numeric,
  referral_earned_usd  numeric,
  referred_count       integer NOT NULL DEFAULT 0,
  computed_at          timestamptz,
  revision             bigint NOT NULL DEFAULT 0,
  FOREIGN KEY (payout_wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id)
);
CREATE INDEX ON reward.totals (payout_wallet_id, principal_id);

CREATE TABLE reward.entries (                                   -- worker; RLS; append-only
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  principal_id  uuid NOT NULL REFERENCES users.principals,
  kind          text NOT NULL CHECK (kind IN ('points_trading', 'points_referral', 'points_quest', 'cashback',
                  'referral', 'claim')),
  amount        numeric NOT NULL,                             -- points, or USD for the others
  fee_charge_id uuid,                                         -- the fee it came from
  quest_id      uuid,
  claim_id      uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (principal_id, kind, fee_charge_id, quest_id, claim_id)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON reward.entries
  FOR EACH ROW EXECUTE FUNCTION types.reject_change();

CREATE TABLE reward.referrals (                                 -- api; RLS for both sides; the direct referrer
  referred_id uuid PRIMARY KEY REFERENCES users.principals,
  referrer_id uuid NOT NULL REFERENCES users.principals,
  kind        text NOT NULL CHECK (kind IN ('direct', 'indirect')),
  attached_at timestamptz NOT NULL DEFAULT now(),
  points      numeric NOT NULL DEFAULT 0,                     -- what the referrer earned from this user, stored
  earned_usd  numeric NOT NULL DEFAULT 0,
  CHECK (referred_id <> referrer_id)
);
CREATE INDEX ON reward.referrals (referrer_id, attached_at DESC, referred_id);

CREATE TABLE reward.referral_links (                            -- worker; every referrer up to two levels
  referrer_id uuid REFERENCES users.principals,
  referred_id uuid REFERENCES users.principals,
  depth       smallint NOT NULL CHECK (depth IN (1, 2)),
  points      numeric NOT NULL DEFAULT 0,
  earned_usd  numeric NOT NULL DEFAULT 0,
  attached_at timestamptz NOT NULL,
  PRIMARY KEY (referrer_id, referred_id),
  CHECK (referrer_id <> referred_id)
);
CREATE INDEX ON reward.referral_links (referred_id);
CREATE INDEX ON reward.referral_links (referrer_id, attached_at DESC);

CREATE TABLE reward.quests (                                    -- console
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  slug           text NOT NULL UNIQUE,
  definition     types.doc NOT NULL,                          -- title, unit, goal, what counts, bonus points
  schema_version smallint NOT NULL,
  starts_at      timestamptz NOT NULL,
  ends_at        timestamptz,
  set_by         uuid NOT NULL REFERENCES console.maintainers
);

CREATE TABLE reward.quest_progress (                            -- worker; RLS
  principal_id uuid REFERENCES users.principals,
  quest_id     uuid REFERENCES reward.quests,
  progress     numeric NOT NULL DEFAULT 0,
  completed_at timestamptz,
  PRIMARY KEY (principal_id, quest_id)
);
CREATE INDEX ON reward.quest_progress (quest_id);

CREATE TABLE reward.claims (                                    -- api creates, the worker or console pays (ADR-0144)
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  public_id           text NOT NULL UNIQUE DEFAULT types.new_public_id(),
  principal_id        uuid NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('cashback', 'referral')),
  chain_no            smallint NOT NULL REFERENCES network.chains,
  value_usd           numeric NOT NULL,
  token_id            bigint NOT NULL REFERENCES asset.tokens,
  amount              types.uint256 NOT NULL,
  recipient_wallet_id uuid NOT NULL,
  status              text NOT NULL CHECK (status IN ('queued', 'pending', 'paid', 'unknown')),
  tx_hash             types.hash,
  paid_by             uuid REFERENCES console.maintainers,    -- NULL when the worker paid it (ADR-0187)
  requested_at        timestamptz NOT NULL DEFAULT now(),
  paid_at             timestamptz,
  FOREIGN KEY (recipient_wallet_id, principal_id) REFERENCES wallet.wallets (id, principal_id),
  CHECK ((status = 'paid') = (paid_at IS NOT NULL))
);
CREATE INDEX ON reward.claims (recipient_wallet_id, principal_id);
CREATE INDEX ON reward.claims (token_id);
CREATE INDEX ON reward.claims (principal_id, requested_at DESC, id);

CREATE TABLE reward.treasury_addresses (                        -- console (ADR-0187): each chain's payout wallet
  chain_no       smallint REFERENCES network.chains,
  starts_at      timestamptz,
  address        types.address NOT NULL,
  set_by         uuid NOT NULL REFERENCES console.maintainers,
  PRIMARY KEY (chain_no, starts_at)
);

CREATE TABLE reward.leaderboard_snapshots (                     -- worker
  id       uuid PRIMARY KEY DEFAULT uuidv7(),
  taken_at timestamptz NOT NULL
);

CREATE TABLE reward.leaderboard_entries (                       -- worker; read through reward.leaderboard
  snapshot_id     uuid REFERENCES reward.leaderboard_snapshots,
  rank            integer CHECK (rank > 0),
  principal_id    uuid NOT NULL REFERENCES users.principals,
  public_id       text NOT NULL,
  tier            smallint NOT NULL,
  points_trading  numeric NOT NULL,
  points_referral numeric NOT NULL,
  points_total    numeric NOT NULL,
  PRIMARY KEY (snapshot_id, rank),
  UNIQUE (snapshot_id, principal_id)                          -- "jump to my rank"
);
CREATE INDEX ON reward.leaderboard_entries (principal_id);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE reward.leaderboard_entries, reward.leaderboard_snapshots, reward.treasury_addresses, reward.claims,
  reward.quest_progress, reward.quests, reward.referral_links, reward.referrals, reward.entries, reward.totals,
  reward.referral_overrides, reward.programs;
DROP TABLE alert.deliveries, alert.notifications, alert.rules;
`,
  );
}

export default { up, down } satisfies Migration;
