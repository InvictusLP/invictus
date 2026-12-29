import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inject, test } from 'vitest';

test('Rust worker matches TypeScript and recovers interrupted jobs on the migrated test cluster', () => {
  // The generated Testcontainers URL goes through stdin only.
  execFileSync(process.execPath, [fileURLToPath(new URL('../../rust/tests/parity.mjs', import.meta.url))], {
    input: inject('databaseUrl'),
    stdio: ['pipe', 'inherit', 'inherit'],
    timeout: 840_000,
  });
}, 900_000);
