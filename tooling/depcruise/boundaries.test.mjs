// The import-graph rules on a deliberate violation: a web file importing packages/db fails under the rule's name, a web
// file importing schemas passes, a build output file is not cruised, and the check prints no missing-compiler message.
// The rules match on repository paths, so the files are copied into a scratch tree laid out like the repository.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

const root = new URL('../../', import.meta.url).pathname;
const config = join(root, '.dependency-cruiser.cjs');
const cruiser = join(root, 'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs');
const fixture = join(root, 'tooling/depcruise/fixtures/forbidden-web-import.ts');

let tree;
beforeEach(() => {
  tree = mkdtempSync(join(tmpdir(), 'boundaries-'));
  // The config reads the web's `@/` alias from tooling/, relative to the working directory.
  mkdirSync(join(tree, 'tooling'));
  cpSync(join(root, 'tooling/depcruise-alias.cjs'), join(tree, 'tooling/depcruise-alias.cjs'));
  mkdirSync(join(tree, 'apps/web/src'), { recursive: true });
  mkdirSync(join(tree, 'apps/web/out'), { recursive: true });
  mkdirSync(join(tree, 'packages/db/src'), { recursive: true });
  mkdirSync(join(tree, 'packages/schemas/src'), { recursive: true });
  cpSync(fixture, join(tree, 'apps/web/src/forbidden.ts'));
  cpSync(fixture, join(tree, 'apps/web/out/build-output.ts'));
  writeFileSync(
    join(tree, 'apps/web/src/clean.ts'),
    "import { wire } from '../../../packages/schemas/src/index';\n\nexport const ok = wire;\n",
  );
  writeFileSync(join(tree, 'packages/db/src/index.ts'), 'export const db = 1;\n');
  writeFileSync(join(tree, 'packages/schemas/src/index.ts'), 'export const wire = 1;\n');
});
afterEach(() => rmSync(tree, { recursive: true, force: true }));

function cruise() {
  const run = spawnSync(process.execPath, [cruiser, '--config', config, '--output-type', 'err', 'apps', 'packages'], {
    cwd: tree,
    encoding: 'utf8',
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

describe('import-graph boundaries', () => {
  it('fails a web file importing packages/db under the rule name, and not the clean or build-output files', () => {
    const { status, output } = cruise();
    assert.notEqual(status, 0, output);
    assert.match(output, /web-only-schemas-core-and-ui: apps\/web\/src\/forbidden\.ts/);
    assert.doesNotMatch(output, /clean\.ts/);
    assert.doesNotMatch(output, /apps\/web\/out/);
  });

  it('prints no missing-compiler message', () => {
    const { output } = cruise();
    assert.doesNotMatch(output, /missing-tsc-transpiler/);
  });
});
