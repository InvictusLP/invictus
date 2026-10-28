import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// 0003 has already shipped. Add these FK targets before the market migrations also on existing databases.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE dex.deployments ADD CONSTRAINT deployments_deployment_chain_key UNIQUE (deployment_id, chain_no);
ALTER TABLE dex.hooks ADD CONSTRAINT hooks_hook_deployment_key UNIQUE (hook_id, deployment_id);
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
ALTER TABLE dex.hooks DROP CONSTRAINT hooks_hook_deployment_key;
ALTER TABLE dex.deployments DROP CONSTRAINT deployments_deployment_chain_key;
`,
  );
}

export default { up, down } satisfies Migration;
