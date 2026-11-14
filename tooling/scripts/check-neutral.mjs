// Fails when a tracked file cites a decision record, a spec or research id, or another repository, so a comment states
// its rule directly. The allowlist holds the files where such a link is behaviour.
import { spawnSync } from 'node:child_process';

const pattern = String.raw`ADR-?[0-9]{3,4}|\b(FR|NFR|WP|GAP)-[0-9]+\b|invictus-(specs|research)|InvictusLP/(specs|research|archive-[a-z]+)\b|frzxw[/]`;
const allowed = new Set(['.github/ISSUE_TEMPLATE/config.yml']);
const excludes = [':!pnpm-lock.yaml', ':!packages/protocols/src/**/abi/**'];

const result = spawnSync('git', ['grep', '-nIE', pattern, '--', '.', ...excludes], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (result.status !== 0 && result.status !== 1) {
  console.error(result.stderr || 'git grep failed');
  process.exit(2);
}

const hits = result.stdout
  .split('\n')
  .filter(Boolean)
  .map((line) => line.split(':').slice(0, 2).join(':'))
  .filter((hit) => !allowed.has(hit.split(':')[0]));

if (hits.length > 0) {
  console.error(`Citations of decisions, specs or other repositories (state the rule instead):\n${hits.join('\n')}`);
  process.exit(1);
}
console.log('No citations of decisions, specs or other repositories.');
