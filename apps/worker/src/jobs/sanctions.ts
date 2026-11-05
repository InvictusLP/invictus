import { type DB, replaceSanctioned } from '@invictus/db';
import { type Deps, ofacAddresses } from '@invictus/providers';
import type { Kysely } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';

type SanctionsSettings = Readonly<{ tick_s: number }>;
export type SanctionsReport = Readonly<{ evm: number; svm: number }>;

const DAY_MS = 86_400_000;

/**
 * Copies the list's EVM and Solana addresses into `compliance.sanctioned_addresses`, stamped with the day, and removes
 * the ones no longer listed. With no answer it throws the reason, so the job is retried and the stored list stays as
 * it was: a list that could not be read is never taken for an empty one. Run twice in a day it writes the same rows.
 */
export async function refreshSanctions(options: {
  db: Kysely<DB>;
  fetchDeps: Pick<Deps, 'fetch'>;
  now: Date;
}): Promise<SanctionsReport> {
  const read = await ofacAddresses(options.fetchDeps);
  if ('unavailable' in read) throw new Error(`no sanctions list: ${read.unavailable}`);
  const day = new Date(Math.floor(options.now.getTime() / DAY_MS) * DAY_MS);
  await replaceSanctioned(options.db, read.addresses, day);
  return {
    evm: read.addresses.filter((entry) => entry.vm === 'evm').length,
    svm: read.addresses.filter((entry) => entry.vm === 'svm').length,
  };
}

export type SanctionsOptions = Readonly<{
  db: Kysely<DB>;
  queues: Queues;
  fetchDeps: Pick<Deps, 'fetch'>;
  settings: () => SanctionsSettings;
  now: () => number;
  onReport: (report: SanctionsReport) => void;
}>;

/** The `sanctions` job: the list read once a day by default. */
export function createSanctions(options: SanctionsOptions) {
  const handler: NonNullable<Handlers['sanctions']> = async () => {
    options.onReport(
      await refreshSanctions({ db: options.db, fetchDeps: options.fetchDeps, now: new Date(options.now()) }),
    );
  };
  return {
    handler,
    schedule: () => options.queues.schedule('sanctions', { day: 0 }, options.settings().tick_s * 1000),
  };
}
