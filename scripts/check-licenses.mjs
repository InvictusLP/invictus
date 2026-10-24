// ADR-0013: every installed package's license is in the allowed list. In an SPDX expression, OR needs one allowed
// license and AND needs all of them.
import { execFileSync } from 'node:child_process';

const allowed = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'MPL-2.0',
  'Python-2.0',
  'PSF-2.0',
]);
const isAllowed = (expression) =>
  expression
    .replace(/[()]/g, '')
    .split(/\s+OR\s+/)
    .some((alternative) => alternative.split(/\s+AND\s+/).every((license) => allowed.has(license.trim())));

const report = JSON.parse(execFileSync('pnpm', ['licenses', 'list', '--json'], { encoding: 'utf8' }));
const refused = Object.entries(report)
  .filter(([license]) => !isAllowed(license))
  .flatMap(([license, packages]) => packages.map((p) => `${p.name}@${p.versions.join(', ')}: ${license}`));
if (refused.length > 0) {
  console.error(`Licenses outside the allowed list:\n${refused.join('\n')}`);
  process.exit(1);
}
console.log(`Licenses allowed: ${Object.values(report).flat().length} packages.`);
