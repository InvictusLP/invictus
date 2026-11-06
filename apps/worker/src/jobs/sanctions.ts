import { type DB, replaceSanctioned } from '@invictus/db';
import { type Deps, ofacAddresses } from '@invictus/providers';
import type { Kysely } from 'kysely';
import type { Handlers, Queues } from '../queues.ts';

type SanctionsSettings = Readonly<{ tick_s: number }>;
type SanctionsReport = Readonly<{ evm: number; svm: number; applied: boolean }>;

/**
 * Copies the list's EVM and Solana addresses into `compliance.sanctioned_addresses`, each stamped with the time the list
 * was read, and removes the ones no longer listed. With no answer, or an answer that is not the whole list, it throws
 * the reason so the job is retried and the stored list stays as it was: a list that could not be read is never taken
 * for an empty or a shorter one. A copy older than what is stored is dropped (`applied: false`). Run twice it leaves
 * the same addresses and entries.
 */
export async function refreshSanctions(options: {
  db: Kysely<DB>;
  fetchDeps: Pick<Deps, 'fetch'>;
  now: Date;
}): Promise<SanctionsReport> {
  const read = await ofacAddresses(options.fetchDeps);
  if ('unavailable' in read) throw new Error(`no sanctions list: ${read.unavailable}`);
  const applied = await replaceSanctioned(options.db, read.addresses, options.now);
  return {
    evm: read.addresses.filter((entry) => entry.vm === 'evm').length,
    svm: read.addresses.filter((entry) => entry.vm === 'svm').length,
    applied,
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
