import type { TestProject } from 'vitest/node';
import { startPostgres } from '../index.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

// One Postgres for the whole run. Tests create their own databases inside it and never touch this one's data.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const postgres = await startPostgres();
  project.provide('databaseUrl', postgres.url);
  return postgres.stop;
}
