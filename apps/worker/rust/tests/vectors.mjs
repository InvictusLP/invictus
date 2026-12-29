import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const regenerate = process.argv[2] === '--regenerate';
const names = [
  'attention',
  'discover',
  'display',
  'enrich',
  'fees',
  'fx',
  'history',
  'logs',
  'manager',
  'multicall',
  'entropy',
  'refresh',
  'risks',
  'sanctions',
  'settings',
  'token-facts',
  'wallet',
  'warm',
];
for (const name of names) {
  // Each TypeScript comparison runs in isolation, including the module hooks in the enrichment oracle.
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL(`./${name}.mjs`, import.meta.url)), ...(regenerate ? ['--regenerate'] : [])],
    { stdio: 'inherit' },
  );
}
if (regenerate) {
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL('../../../../node_modules/@biomejs/biome/bin/biome', import.meta.url)),
      'format',
      '--write',
      ...names.concat('launch').map((name) => fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url))),
    ],
    { stdio: 'inherit' },
  );
}
console.log(`${names.length} TypeScript fixture comparisons ${regenerate ? 'regenerated' : 'passed'}`);
