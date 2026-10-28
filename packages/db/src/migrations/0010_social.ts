import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// Traders who publish a track record, their published wallets, stats and daily equity for the copy-trading
// leaderboard, and follows (ADR-0176). Separate from the points leaderboard of reward.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE social.traders (                                   -- api; publishing needs a public_profile consent
  principal_id      uuid PRIMARY KEY,
  alias             text UNIQUE CHECK (alias ~ '^[A-Za-z0-9_]{3,24}$'),
  bio               text CHECK (char_length(bio) <= 280),     -- untrusted text: never an instruction to an agent
  status            text NOT NULL DEFAULT 'listed' CHECK (status IN ('listed', 'paused', 'delisted')),
  status_reason     text,
  copyable          boolean NOT NULL DEFAULT true,            -- others may copy, or only follow
  display_delay_min smallint NOT NULL DEFAULT 0 CHECK (display_delay_min BETWEEN 0 AND 60),
  settings          types.doc NOT NULL DEFAULT '{}',
  consent_id        uuid NOT NULL,
  listed_at         timestamptz NOT NULL DEFAULT now(),
  revision          bigint NOT NULL DEFAULT 0,
  FOREIGN KEY (consent_id, principal_id) REFERENCES users.consents (id, principal_id),
  CHECK ((status = 'delisted') = (status_reason IS NOT NULL))
);
CREATE INDEX ON social.traders (consent_id, principal_id);

CREATE TABLE social.trader_wallets (                            -- api; signing wallets only
  principal_id uuid REFERENCES social.traders,
  wallet_id    uuid,
  kind         text NOT NULL CHECK (kind <> 'watch'),
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal_id, wallet_id),
  FOREIGN KEY (wallet_id, principal_id, kind) REFERENCES wallet.wallets (id, principal_id, kind)
);
CREATE INDEX ON social.trader_wallets (wallet_id, principal_id, kind);

CREATE TABLE social.trader_stats (                              -- worker; the leaderboard's read model
  principal_id     uuid REFERENCES social.traders,
  period           text CHECK (period IN ('7d', '30d', '90d', 'all', 'since_listed')),
  realized_usd     numeric,
  roi_pct          numeric,
  win_rate_pct     numeric,
  closed           integer NOT NULL DEFAULT 0,
  wins             integer NOT NULL DEFAULT 0,
  max_drawdown_pct numeric,                                   -- from trader_days
  avg_hold_seconds bigint,
  capital_usd      numeric,                                   -- deposited over the period
  open_value_usd   numeric,
  followers        integer NOT NULL DEFAULT 0,
  copiers          integer NOT NULL DEFAULT 0,
  copied_value_usd numeric,                                   -- what copiers hold through this trader now
  eligible         boolean NOT NULL,                          -- least closed positions, capital and age
  partial          boolean NOT NULL DEFAULT false,
  as_of            timestamptz NOT NULL,
  PRIMARY KEY (principal_id, period)
);
CREATE INDEX ON social.trader_stats (period, realized_usd DESC NULLS LAST, principal_id) WHERE eligible;
CREATE INDEX ON social.trader_stats (period, roi_pct DESC NULLS LAST, principal_id) WHERE eligible;
CREATE INDEX ON social.trader_stats (period, win_rate_pct DESC NULLS LAST, principal_id) WHERE eligible;
CREATE INDEX ON social.trader_stats (period, copiers DESC, principal_id) WHERE eligible;

CREATE TABLE social.trader_days (                               -- worker; equity per day of the published wallets
  principal_id uuid REFERENCES social.traders,
  day          date,
  equity_usd   numeric,
  realized_usd numeric,
  closed       integer NOT NULL DEFAULT 0,
  PRIMARY KEY (principal_id, day)
);

CREATE TABLE social.follows (                                   -- api; RLS on follower_id; alerts on a trader's moves
  follower_id uuid REFERENCES users.principals,
  trader_id   uuid REFERENCES social.traders,
  followed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, trader_id),
  CHECK (follower_id <> trader_id)
);
CREATE INDEX ON social.follows (trader_id);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    'DROP TABLE social.follows, social.trader_days, social.trader_stats, social.trader_wallets, social.traders;',
  );
}

export default { up, down } satisfies Migration;
