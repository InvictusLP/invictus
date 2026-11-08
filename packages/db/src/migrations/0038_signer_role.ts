import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// The role `signer` (created by bootstrap/roles.sql) is the one process that may sign for an operation. It reads what it
// needs to build a leg and writes only the signed attempt and the status of a step: never `users.*`, never an
// operation's review or confirmation, never a wallet. It acts across accounts like the worker, but through named
// policies that allow only those commands. The operation gains what the review and its recovery need.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE execution.operations
  ADD COLUMN signer text,                                               -- who signs, as the review states it
  ADD COLUMN review_version integer NOT NULL DEFAULT 1,
  ADD COLUMN expires_at timestamptz,                                    -- the review is rebuilt past it
  ADD COLUMN recover_of uuid,                                           -- the operation this one recovers
  ADD CONSTRAINT operations_signer_check CHECK (signer IN ('embedded', 'linked')) NOT VALID,
  ADD CONSTRAINT operations_review_version_check CHECK (review_version >= 1) NOT VALID,
  ADD CONSTRAINT operations_recover_of_fkey FOREIGN KEY (recover_of, principal_id)
    REFERENCES execution.operations (id, principal_id) NOT VALID;
ALTER TABLE users.identities ADD COLUMN last_used_at timestamptz;

GRANT USAGE ON SCHEMA execution, wallet, network, asset, system TO signer;
GRANT SELECT ON execution.operations, execution.steps, execution.attempts, execution.nonces, execution.reservations,
  execution.action_flags, wallet.wallets, wallet.grants, network.chains, asset.tokens, system.settings TO signer;
GRANT INSERT ON execution.steps, execution.attempts TO signer;
GRANT UPDATE (status) ON execution.steps TO signer;
GRANT UPDATE (outcome, included_block, first_sent_at) ON execution.attempts TO signer;

CREATE POLICY signer_read ON execution.operations FOR SELECT TO signer USING (true);
CREATE POLICY signer_read ON execution.nonces FOR SELECT TO signer USING (true);
CREATE POLICY signer_read ON execution.reservations FOR SELECT TO signer USING (true);
CREATE POLICY signer_read ON wallet.wallets FOR SELECT TO signer USING (true);
CREATE POLICY signer_read ON wallet.grants FOR SELECT TO signer USING (true);
CREATE POLICY signer_read ON execution.steps FOR SELECT TO signer USING (true);
CREATE POLICY signer_read ON execution.attempts FOR SELECT TO signer USING (true);
CREATE POLICY signer_insert ON execution.steps FOR INSERT TO signer WITH CHECK (true);
CREATE POLICY signer_update ON execution.steps FOR UPDATE TO signer USING (true) WITH CHECK (true);
CREATE POLICY signer_insert ON execution.attempts FOR INSERT TO signer WITH CHECK (true);
CREATE POLICY signer_update ON execution.attempts FOR UPDATE TO signer USING (true) WITH CHECK (true);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP POLICY signer_read ON execution.operations;
DROP POLICY signer_read ON execution.nonces;
DROP POLICY signer_read ON execution.reservations;
DROP POLICY signer_read ON wallet.wallets;
DROP POLICY signer_read ON wallet.grants;
DROP POLICY signer_read ON execution.steps;
DROP POLICY signer_read ON execution.attempts;
DROP POLICY signer_insert ON execution.steps;
DROP POLICY signer_insert ON execution.attempts;
DROP POLICY signer_update ON execution.steps;
DROP POLICY signer_update ON execution.attempts;
REVOKE ALL ON ALL TABLES IN SCHEMA execution, wallet, network, asset, system FROM signer;
REVOKE USAGE ON SCHEMA execution, wallet, network, asset, system FROM signer;
ALTER TABLE users.identities DROP COLUMN last_used_at;
ALTER TABLE execution.operations DROP COLUMN recover_of, DROP COLUMN expires_at, DROP COLUMN review_version,
  DROP COLUMN signer;
`,
  );
}

export default { up, down } satisfies Migration;
