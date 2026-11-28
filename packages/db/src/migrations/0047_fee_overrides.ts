import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A maintainer may set a fee for one account: a custom rate, or an exemption (no rate), with a reason and an optional
// expiry. The table stays append-only in practice: a change ends the row and adds another, a removal marks it, so the
// history of an account's fee is the rows themselves. The charge path reads the live row before the schedule. The
// table is written by the console only (the api and worker only read it, each through its existing row policy) and is
// small, so each statement is quick.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE execution.fee_exemptions
  ADD COLUMN rate_billionths bigint CHECK (rate_billionths BETWEEN 0 AND 1000000000),   -- NULL: exempt (rate 0)
  ADD COLUMN reason          text,
  ADD COLUMN created_at      timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN removed_at      timestamptz,
  ADD COLUMN removed_by      uuid REFERENCES console.maintainers;
ALTER TABLE execution.fee_exemptions
  ADD CONSTRAINT fee_exemptions_reason_check CHECK (reason IS NOT NULL AND char_length(reason) BETWEEN 1 AND 500) NOT VALID,
  ADD CONSTRAINT fee_exemptions_removal_check CHECK ((removed_at IS NULL) = (removed_by IS NULL));
ALTER TABLE execution.fee_exemptions VALIDATE CONSTRAINT fee_exemptions_reason_check;

-- The read path of the charge: an account's live override of one fee kind, the latest start first.
DROP INDEX execution.fee_exemptions_principal_id_fee_kind_idx;
CREATE INDEX ON execution.fee_exemptions (principal_id, fee_kind, starts_at DESC) WHERE removed_at IS NULL;
CREATE INDEX ON execution.fee_exemptions (removed_by) WHERE removed_by IS NOT NULL;
CREATE INDEX ON execution.fee_exemptions (set_by);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP INDEX execution.fee_exemptions_set_by_idx;
DROP INDEX execution.fee_exemptions_removed_by_idx;
DROP INDEX execution.fee_exemptions_principal_id_fee_kind_starts_at_idx;
CREATE INDEX ON execution.fee_exemptions (principal_id, fee_kind);
ALTER TABLE execution.fee_exemptions
  DROP CONSTRAINT fee_exemptions_removal_check, DROP CONSTRAINT fee_exemptions_reason_check,
  DROP COLUMN removed_by, DROP COLUMN removed_at, DROP COLUMN created_at, DROP COLUMN reason,
  DROP COLUMN rate_billionths;
`,
  );
}

export default { up, down } satisfies Migration;
