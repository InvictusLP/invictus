// Fails when a tracked source file is named after its own folder (`orient/orient.ts`, `sources/sources.test.ts`): the
// folder already says what it holds, so the file names its part of it.
import { spawnSync } from 'node:child_process';

const result = spawnSync('git', ['ls-files', '--', '*.ts', '*.tsx', '*.mts', '*.mjs', '*.cjs'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (result.status !== 0) {
  console.error(result.stderr || 'git ls-files failed');
  process.exit(2);
}

const stem = (name) => name.replace(/\.(test|spec)(?=\.)/, '').replace(/\.(d\.)?[cm]?tsx?$|\.[cm]?js$/, '');
const hits = result.stdout
  .split('\n')
  .filter(Boolean)
  .filter((path) => {
    const parts = path.split('/');
    return parts.length > 1 && stem(parts.at(-1)) === parts.at(-2);
  });

if (hits.length > 0) {
  console.error(`Files named after their folder (name the part they hold instead):\n${hits.join('\n')}`);
  process.exit(1);
}
console.log('No file is named after its folder.');
