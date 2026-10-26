// Writes `openapi.json` from the registry, or with `--check` fails when the committed file differs from it.
import { readFile, writeFile } from 'node:fs/promises';
import { buildOpenApi } from '../src/openapi.ts';

const target = new URL('../openapi.json', import.meta.url);
const text = `${JSON.stringify(buildOpenApi(), null, 2)}\n`;

if (process.argv.includes('--check')) {
  const committed = await readFile(target, 'utf8').catch(() => '');
  if (committed !== text) {
    console.error(
      'packages/contracts/openapi.json differs from the registry: run `pnpm --filter @invictus/contracts generate`.',
    );
    process.exit(1);
  }
  console.log('packages/contracts/openapi.json matches the registry.');
} else {
  await writeFile(target, text);
  console.log('Wrote packages/contracts/openapi.json.');
}
