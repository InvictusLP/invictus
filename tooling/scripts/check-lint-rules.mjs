// The INVICTUS lint plugins (tooling/biome/*.grit, named in biome.json) must report exactly the lines of the fixture
// marked `flagged`: a rule that stops matching, or starts matching safe code, fails CI. The fixture is linted in a
// directory of its own, outside the repository's configuration, with only the plugins on.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const fixture = 'tooling/biome/fixtures/dangerous.ts';
const plugins = JSON.parse(readFileSync('biome.json', 'utf8')).plugins.map((plugin) => resolve(plugin));
const expected = readFileSync(fixture, 'utf8')
  .split('\n')
  .flatMap((line, index) => (line.endsWith('// flagged') ? [index + 1] : []));

const dir = mkdtempSync(join(tmpdir(), 'lint-rules-'));
let output = '';
try {
  copyFileSync(fixture, join(dir, 'dangerous.ts'));
  writeFileSync(
    join(dir, 'biome.json'),
    JSON.stringify({ linter: { enabled: true, rules: { recommended: false } }, plugins }),
  );
  output = execFileSync(
    resolve('node_modules/.bin/biome'),
    ['lint', '--max-diagnostics=none', '--reporter=json', '.'],
    {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
} catch (failure) {
  output = String(failure.stdout ?? '');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const report = JSON.parse(output.slice(output.indexOf('{')));
const reported = [
  ...new Set(
    report.diagnostics.filter((diagnostic) => diagnostic.category === 'plugin').map((d) => d.location.start.line),
  ),
].sort((a, b) => a - b);
if (reported.length !== expected.length || reported.some((line, index) => line !== expected[index])) {
  console.error(`Lint plugins: expected lines ${expected.join(', ')}; reported ${reported.join(', ') || 'none'}.`);
  process.exit(1);
}
console.log(`Lint plugins: all ${reported.length} dangerous lines reported, and no safe line.`);
