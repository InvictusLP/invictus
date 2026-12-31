import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const CHANGES_SH = resolve('tooling/scripts/changes.sh');
const TURBO_JSON = resolve('turbo.json');
const TURBO_BIN = resolve('node_modules/.bin/turbo');
const SOLANA_FIXTURE = 'packages/protocols/tests/fixtures/raydium-clmm-swaps.json';

function changesFor(files) {
  const dir = mkdtempSync(join(tmpdir(), 'invictus-changes-'));
  try {
    const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    writeFileSync(join(dir, 'README.md'), 'init\n');
    git(['add', 'README.md']);
    git(['commit', '-q', '-m', 'init']);
    const base = git(['rev-parse', 'HEAD']).trim();

    for (const file of files) {
      const full = join(dir, file);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, 'changed\n');
      git(['add', file]);
    }
    git(['commit', '-q', '-m', 'change']);
    const out = execFileSync('sh', [CHANGES_SH, base], { cwd: dir, encoding: 'utf8' });
    return Object.fromEntries(
      out
        .trim()
        .split('\n')
        .map((line) => line.split('=')),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('changes.sh keeps doc-only, node-only, and rust-only gates separate', () => {
  const docsOnly = changesFor(['docs/note.md']);
  assert.equal(docsOnly.code, 'false');
  assert.equal(docsOnly.node, 'false');
  assert.equal(docsOnly.rust, 'false');

  const nodeOnly = changesFor(['packages/core/src/example.ts']);
  assert.equal(nodeOnly.code, 'true');
  assert.equal(nodeOnly.node, 'true');
  assert.equal(nodeOnly.rust, 'false');

  const rustOnly = changesFor(['apps/indexer-evm/src/main.rs']);
  assert.equal(rustOnly.code, 'true');
  assert.equal(rustOnly.node, 'false');
  assert.equal(rustOnly.rust, 'true');

  const cargoOnly = changesFor(['Cargo.toml']);
  assert.equal(cargoOnly.code, 'true');
  assert.equal(cargoOnly.node, 'false');
  assert.equal(cargoOnly.rust, 'true');

  const idlOnly = changesFor(['packages/protocols/src/meteora/idl/sources.json']);
  assert.equal(idlOnly.code, 'true');
  assert.equal(idlOnly.node, 'true');
  assert.equal(idlOnly.rust, 'true');

  const abiOnly = changesFor(['packages/protocols/src/uniswap/abi/v3-pool.json']);
  assert.equal(abiOnly.code, 'true');
  assert.equal(abiOnly.node, 'true');
  assert.equal(abiOnly.rust, 'true');

  const replayOnly = changesFor([SOLANA_FIXTURE]);
  assert.equal(replayOnly.node, 'true');
  assert.equal(replayOnly.rust, 'true');

  const protocolTsOnly = changesFor(['packages/protocols/src/uniswap/v3.ts']);
  assert.equal(protocolTsOnly.code, 'true');
  assert.equal(protocolTsOnly.node, 'true');
  assert.equal(protocolTsOnly.rust, 'false');

  const abiDocOnly = changesFor(['packages/protocols/src/uniswap/abi/README.md']);
  assert.equal(abiDocOnly.code, 'false');
  assert.equal(abiDocOnly.node, 'false');
  assert.equal(abiDocOnly.rust, 'false');
});

test('changes.sh runs only the test suites a change can reach', () => {
  const suites = (files) => JSON.parse(changesFor(files).suites);
  assert.deepEqual(suites(['docs/note.md']), []);
  assert.deepEqual(suites(['Cargo.lock', 'apps/api/rust/src/main.rs']), []);
  assert.deepEqual(suites(['apps/web/src/app/page.tsx']), ['rest']);
  assert.deepEqual(suites(['apps/worker/src/main.ts']), ['worker', 'rest']);
  assert.deepEqual(suites(['apps/worker/src/jobs/alert-range.ts']), ['worker', 'rest']);
  for (const shared of [
    'packages/db/src/index.ts',
    'pnpm-lock.yaml',
    '.github/workflows/ci.yml',
    'infra/compose/compose-base.yaml',
  ])
    assert.deepEqual(suites([shared]), ['api', 'worker', 'indexer', 'rest']);
});

test('changes.sh selects Rust checks for each input in isolation', () => {
  const cases = {
    rust: [
      'Cargo.toml',
      'Cargo.lock',
      'rust-toolchain.toml',
      '.cargo/config.toml',
      'deny.toml',
      'packages/providers/rust/Cargo.toml',
      'packages/providers/src/lib.rs',
      'packages/providers/rust/src/http.rs',
      'crates/new/src/q.sql',
      'sql/x.sql',
      'queries/seed.SQL',
      'apps/api/src/public_v1/announcements.sql',
      'apps/worker/src/intake/cache/take.lua',
      'apps/worker/rust/src/intake/market/cards.sql',
      'apps/worker/rust/src/intake/cache/take.lua',
      'apps/indexer/rust/src/process/registry.json',
      'apps/indexer/rust/src/process/bounds.txt',
      'apps/indexer/rust/tests/fixtures/résumé.json',
      'packages/db/rust/tests/fixtures/seed.sql',
      'packages/protocols/rust/decoder.sha256',
      'packages/protocols/rust/regenerate.sh',
      'packages/protocols/rust/src/generated/clmm.rs',
      'packages/protocols/src/uniswap/abi/v3-pool.json',
      'packages/protocols/src/meteora/idl/dlmm.json',
      'packages/protocols/tests/fixtures/raydium-clmm-pool.json',
      'packages/protocols/tests/fixtures/uniswap-v2-swaps.json',
      'packages/providers/tests/fixtures/jupiter-tokens-v2-search-solana.json',
      'packages/transactions/rust/tests/fixtures/vectors.jsonl',
      'packages/transactions/src/simulate/eth-simulate.test.ts',
      'packages/data/src/live/scripts/set-if-newer.ts',
      'packages/data/src/live/scripts/swaps-rollback.ts',
      'packages/db/src/migrations/0001_foundation.ts',
      'packages/db/src/migrations/index.ts',
      'packages/db/src/schema.ts',
      'packages/db/tests/index.ts',
      'packages/db/tests/fixtures/robinhood-swaps.json',
      'packages/schemas/src/registry.ts',
      'packages/schemas/scripts/generate-openapi.ts',
      'packages/schemas/openapi.json',
      'apps/api/tests/parity/market.test.ts',
      'apps/api/tests/integration/global-setup.ts',
      'apps/api/vitest.parity.config.ts',
      'apps/indexer/tests/fixtures/solana-transactions.json',
      'apps/indexer/tests/sim/run.ts',
      'apps/indexer/tests/integration/database.ts',
      'apps/indexer/rust/tests/pools.mjs',
      'apps/indexer/rust/tests/postgres.mjs',
      'apps/telegram/rust/tests/fakes/linked.mjs',
      'apps/telegram/src/delivery/telegram.ts',
      'apps/worker/rust/tests/parity.mjs',
      'apps/worker/tests/integration/rust-parity.test.ts',
      'apps/worker/vitest.config.ts',
      'apps/api/package.json',
      'packages/db/package.json',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      '.nvmrc',
      'turbo.json',
      '.github/workflows/ci.yml',
      '.github/actions/setup/action.yml',
      'tooling/scripts/changes.sh',
      'tooling/scripts/check-rust.test.mjs',
    ],
    'rust+smoke': [
      'packages/db/bootstrap/roles.sql',
      'packages/db/bootstrap/logins.mjs',
      'apps/api/rust/Dockerfile',
      'apps/telegram/rust/Dockerfile.dockerignore',
      '.dockerignore',
      'infra/compose/indexer.Dockerfile',
      'infra/compose/bootstrap.Dockerfile',
      'infra/compose/compose-base.yaml',
      'infra/compose/rust.yaml',
      'infra/compose/smoke.mjs',
      'tooling/scripts/secrets-env.sh',
    ],
    smoke: ['apps/web/Dockerfile'],
    parity: [
      'apps/api/src/server.ts',
      'apps/indexer/config.ts',
      'apps/indexer/src/engine/registry.ts',
      'packages/protocols/src/uniswap/v3.ts',
      'packages/core/src/chain/slug.ts',
    ],
    neither: [
      'apps/web/src/app/(legal)/layout.tsx',
      'apps/web/package.json',
      'apps/indexer/rust/README.md',
      'apps/api/tests/integration/headers.test.ts',
      'packages/db/tests/integration/migrations.test.ts',
      'packages/schemas/src/openapi.test.ts',
      'packages/protocols/src/uniswap/v3.test.ts',
      'packages/ui/src/button.tsx',
      'sql/notes.sql.md',
      'infra/runbooks/deploy.md',
    ],
  };
  const failures = [];
  for (const [expected, paths] of Object.entries(cases)) {
    for (const path of paths) {
      const { rust, parity, smoke } = changesFor([path]);
      const jobs = [];
      if (rust === 'true') jobs.push('rust');
      else if (parity === 'true') jobs.push('parity');
      if (smoke === 'true') jobs.push('smoke');
      const actual = jobs.join('+') || 'neither';
      if (actual !== expected) failures.push({ path, expected, actual });
    }
  }
  assert.deepEqual(failures, []);
});

test('ci requires a successful Rust job when the plan selects workspace or parity checks', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const gate = workflow.match(/jq -e '[^']+' <<< "\$RESULTS"/)?.[0];
  assert.ok(gate);
  for (const [rust, parity, skip, result, expected] of [
    ['true', 'false', 'false', 'skipped', 1],
    ['false', 'true', 'false', 'skipped', 1],
    ['true', 'false', 'false', 'success', 0],
    ['false', 'true', 'false', 'success', 0],
    ['true', 'true', 'false', 'success', 0],
    ['true', 'false', 'false', 'failure', 1],
    ['false', 'true', 'false', 'cancelled', 1],
    ['false', 'false', 'false', 'skipped', 0],
    ['true', 'true', 'true', 'skipped', 0],
    [undefined, 'false', 'false', 'skipped', 1],
  ]) {
    const needs = {
      plan: { result: 'success', outputs: { rust, parity, skip } },
      check: { result: skip === 'true' ? 'skipped' : 'success' },
      rust: { result },
    };
    const results = JSON.stringify(needs);
    const verdict = spawnSync('bash', ['-c', gate], { env: { PATH: process.env.PATH, RESULTS: results } });
    assert.equal(verdict.status, expected, results);
  }
});

test('turbo native Cargo discovery, binary cache restore, and shared/lock/toolchain invalidation work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'invictus-turbo-rust-'));
  try {
    const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    const turbo = (args, env = {}) =>
      execFileSync(TURBO_BIN, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });

    mkdirSync(join(dir, 'apps/js'), { recursive: true });
    mkdirSync(join(dir, 'crates/reader/src'), { recursive: true });
    mkdirSync(join(dir, 'shared'), { recursive: true });
    const abi = 'packages/protocols/src/uniswap/abi/v3-pool.json';
    const idl = 'packages/protocols/src/meteora/idl/sources.json';
    for (const file of [abi, idl, SOLANA_FIXTURE]) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), '{}');
    }

    writeFileSync(join(dir, '.gitignore'), 'target\n.turbo\nnode_modules\n');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'root', private: true, packageManager: 'pnpm@12.8.1' }),
    );
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n');
    writeFileSync(
      join(dir, 'packages/protocols/package.json'),
      JSON.stringify({ name: '@invictus/protocols', private: true }),
    );
    writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\n');
    writeFileSync(join(dir, 'apps/js/package.json'), JSON.stringify({ name: 'probe-js', private: true }));
    writeFileSync(
      join(dir, 'rust-toolchain.toml'),
      '[toolchain]\nchannel = "1.96.1"\ncomponents = ["rustfmt", "clippy"]\n',
    );
    writeFileSync(
      join(dir, 'Cargo.toml'),
      '[workspace]\nmembers = ["crates/reader"]\nresolver = "2"\n\n[workspace.metadata]\nname = "probe-rust"\n',
    );
    writeFileSync(
      join(dir, 'crates/reader/Cargo.toml'),
      '[package]\nname = "probe-reader"\nversion = "0.1.0"\nedition = "2021"\n',
    );
    writeFileSync(
      join(dir, 'crates/reader/src/main.rs'),
      'fn main() {\n    print!("{}", include_str!("../../../shared/fixture.txt").trim());\n}\n',
    );
    writeFileSync(join(dir, 'shared/fixture.txt'), 'alpha\n');
    const { futureFlags, tasks } = JSON.parse(readFileSync(TURBO_JSON, 'utf8'));
    writeFileSync(
      join(dir, 'turbo.json'),
      JSON.stringify({
        futureFlags,
        tasks: {
          build: tasks.build,
          test: tasks.test,
          'probe-rust#lint': tasks['invictus-rust#lint'],
          'probe-rust#format': tasks['invictus-rust#format'],
          'probe-rust#test': tasks['invictus-rust#test'],
          'probe-reader#build': { inputs: ['$TURBO_DEFAULT$', '$TURBO_ROOT$/shared/fixture.txt'] },
        },
      }),
    );

    execFileSync('cargo', ['generate-lockfile', '--offline'], { cwd: dir });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.name', 'Probe']);
    git(['config', 'user.email', 'probe@localhost']);
    git(['add', '.']);
    git(['commit', '-qm', 'baseline']);
    const base = git(['rev-parse', 'HEAD']);

    const listing = JSON.parse(turbo(['ls', '--output=json']));
    const names = listing.packages.items.map((p) => p.name).sort();
    assert.deepEqual(names, ['@invictus/protocols', 'probe-js', 'probe-reader', 'probe-rust']);

    const dryAll = JSON.parse(turbo(['run', 'format', 'lint', 'test', '--filter=probe-rust', '--dry=json']));
    assert.equal(dryAll.tasks.find((t) => t.taskId === 'probe-rust#format').command, 'cargo fmt --all -- --check');
    assert.equal(
      dryAll.tasks.find((t) => t.taskId === 'probe-rust#lint').command,
      'cargo clippy --workspace --all-targets --all-features --locked -- -D warnings',
    );
    assert.equal(dryAll.tasks.find((t) => t.taskId === 'probe-rust#test').command, 'cargo test --workspace --locked');
    turbo(['run', 'format', 'lint', 'test', '--filter=probe-rust']);

    const before = JSON.parse(turbo(['run', 'build', '--filter=probe-reader', '--dry=json']));
    const beforeHash = before.tasks.find((t) => t.taskId === 'probe-reader#build').hash;

    turbo(['run', 'build', '--filter=probe-reader']);
    const bin = join(dir, 'target/debug/probe-reader');
    assert.equal(execFileSync(bin, [], { encoding: 'utf8' }), 'alpha');

    // Remove built binary and prove Turbo restores only the deliverable from cache.
    rmSync(bin);
    turbo(['run', 'build', '--filter=probe-reader']);
    assert.ok(existsSync(bin));
    assert.equal(execFileSync(bin, [], { encoding: 'utf8' }), 'alpha');

    // Shared input change invalidates hash and marks probe-reader affected.
    writeFileSync(join(dir, 'shared/fixture.txt'), 'beta\n');
    git(['add', 'shared/fixture.txt']);
    git(['commit', '-qm', 'shared input']);
    const afterShared = JSON.parse(
      turbo(['run', 'build', '--affected', '--dry=json'], { TURBO_SCM_BASE: base, TURBO_SCM_HEAD: 'HEAD' }),
    );
    const sharedTask = afterShared.tasks.find((t) => t.taskId === 'probe-reader#build');
    assert.ok(sharedTask);
    assert.notEqual(sharedTask.hash, beforeHash);

    const rustTasks = new Map(dryAll.tasks.map(({ taskId, hash }) => [taskId, hash]));
    for (const file of [abi, idl]) {
      const before = git(['rev-parse', 'HEAD']);
      writeFileSync(join(dir, file), '{"changed":true}');
      git(['add', file]);
      git(['commit', '-qm', 'protocol interface change']);
      const affected = JSON.parse(
        turbo(['run', 'format', 'lint', 'test', '--filter=probe-rust', '--affected', '--dry=json'], {
          TURBO_SCM_BASE: before,
          TURBO_SCM_HEAD: 'HEAD',
        }),
      );
      assert.deepEqual(affected.tasks.map(({ taskId }) => taskId).sort(), [...rustTasks.keys()].sort());
      for (const { taskId, hash } of affected.tasks) {
        assert.notEqual(hash, rustTasks.get(taskId));
        rustTasks.set(taskId, hash);
      }
    }

    const fixtureBase = git(['rev-parse', 'HEAD']);
    writeFileSync(join(dir, SOLANA_FIXTURE), '{"changed":true}');
    git(['add', SOLANA_FIXTURE]);
    git(['commit', '-qm', 'replay fixture change']);
    const fixtureTasks = JSON.parse(
      turbo(['run', 'lint', 'test', '--filter=probe-rust', '--affected', '--dry=json'], {
        TURBO_SCM_BASE: fixtureBase,
        TURBO_SCM_HEAD: 'HEAD',
      }),
    );
    for (const id of ['probe-rust#lint', 'probe-rust#test']) {
      const replay = fixtureTasks.tasks.find(({ taskId }) => taskId === id);
      assert.ok(replay);
      assert.notEqual(replay.hash, rustTasks.get(id));
    }

    // Cargo.lock change marks probe-reader affected.
    const lockBase = git(['rev-parse', 'HEAD']);
    writeFileSync(join(dir, 'Cargo.lock'), `${readFileSync(join(dir, 'Cargo.lock'), 'utf8')}\n# touch\n`);
    git(['add', 'Cargo.lock']);
    git(['commit', '-qm', 'lock change']);
    const afterLock = JSON.parse(
      turbo(['run', 'build', '--affected', '--dry=json'], { TURBO_SCM_BASE: lockBase, TURBO_SCM_HEAD: 'HEAD' }),
    );
    assert.ok(afterLock.tasks.some((t) => t.taskId === 'probe-reader#build'));

    // rust-toolchain.toml change marks probe-reader affected.
    const tcBase = git(['rev-parse', 'HEAD']);
    writeFileSync(
      join(dir, 'rust-toolchain.toml'),
      '[toolchain]\nchannel = "1.99.1"\ncomponents = ["rustfmt", "clippy"]\n',
    );
    git(['add', 'rust-toolchain.toml']);
    git(['commit', '-qm', 'toolchain change']);
    const afterTc = JSON.parse(
      turbo(['run', 'build', '--affected', '--dry=json'], { TURBO_SCM_BASE: tcBase, TURBO_SCM_HEAD: 'HEAD' }),
    );
    assert.ok(afterTc.tasks.some((t) => t.taskId === 'probe-reader#build'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Turbo builds and invalidates both provider identities and their consumers at one root', () => {
  const dir = mkdtempSync(join(tmpdir(), 'invictus-turbo-providers-'));
  try {
    const write = (path, content) => {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    };
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    const turbo = (args, env = {}) =>
      execFileSync(TURBO_BIN, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
    const { packageManager } = JSON.parse(readFileSync('package.json', 'utf8'));
    const { futureFlags, tasks } = JSON.parse(readFileSync(TURBO_JSON, 'utf8'));
    write('turbo.json', JSON.stringify({ futureFlags, tasks: { build: tasks.build } }));
    write('.gitignore', 'target\n.turbo\nnode_modules\nout\n');
    write('package.json', JSON.stringify({ name: 'root', private: true, packageManager }));
    write('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n  - "packages/*"\npmOnFail: ignore\n');
    const scripts = { build: 'node build.mjs' };
    write(
      'packages/providers/package.json',
      JSON.stringify({ name: '@invictus/providers', scripts, exports: './out/value.mjs' }),
    );
    write(
      'apps/js/package.json',
      JSON.stringify({ name: 'probe-js', scripts, dependencies: { '@invictus/providers': 'workspace:*' } }),
    );
    write(
      'packages/providers/build.mjs',
      `import { mkdirSync, copyFileSync } from 'node:fs';
mkdirSync('out', { recursive: true });
copyFileSync('src/value.mjs', 'out/value.mjs');
`,
    );
    write(
      'apps/js/build.mjs',
      `import { mkdirSync, writeFileSync } from 'node:fs';
import value from '@invictus/providers';
mkdirSync('out', { recursive: true });
writeFileSync('out/value.txt', value);
`,
    );
    const js = 'packages/providers/src/value.mjs';
    const rust = 'packages/providers/src/lib.rs';
    write(js, 'export default "js-one";\n');
    write(rust, 'pub const VALUE: &str = "rust-one";\n');
    write(
      'Cargo.toml',
      '[workspace]\nmembers = ["packages/providers", "crates/reader"]\nresolver = "2"\n[workspace.metadata]\nname = "probe-rust"\n',
    );
    write('rust-toolchain.toml', readFileSync('rust-toolchain.toml'));
    write(
      'packages/providers/Cargo.toml',
      '[package]\nname = "invictus-providers"\nversion = "0.1.0"\nedition = "2021"\n',
    );
    write(
      'crates/reader/Cargo.toml',
      `[package]
name = "probe-reader"
version = "0.1.0"
edition = "2021"
[dependencies]
invictus-providers = { path = "../../packages/providers", optional = true }
[features]
default = ["dep:invictus-providers"]
`,
    );
    write('crates/reader/src/main.rs', 'fn main() { print!("{}", invictus_providers::VALUE); }\n');
    execFileSync('pnpm', ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile'], { cwd: dir });
    execFileSync('cargo', ['generate-lockfile', '--offline'], { cwd: dir });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Probe');
    git('config', 'user.email', 'probe@localhost');
    git('add', '.');
    git('commit', '-qm', 'baseline');

    const listing = JSON.parse(turbo(['ls', '--output=json']));
    assert.deepEqual(
      listing.packages.items
        .filter(({ path }) => path === 'packages/providers')
        .map(({ name }) => name)
        .sort(),
      ['@invictus/providers', 'invictus-providers'],
    );
    const plan = (args, env) => JSON.parse(turbo(['run', 'build', ...args, '--dry=json'], env)).tasks;
    const filters = ['--filter=probe-js', '--filter=probe-reader'];
    const baseline = plan(filters);
    for (const [provider, consumer] of [
      ['@invictus/providers', 'probe-js'],
      ['invictus-providers', 'probe-reader'],
    ]) {
      assert.deepEqual(
        plan([`--filter=${provider}`]).map(({ taskId }) => taskId),
        [`${provider}#build`],
      );
      assert.deepEqual(baseline.find((task) => task.package === consumer).dependencies, [`${provider}#build`]);
    }
    const checkOutputs = (jsValue, rustValue) => {
      assert.equal(readFileSync(join(dir, 'apps/js/out/value.txt'), 'utf8'), jsValue);
      assert.equal(execFileSync(join(dir, 'target/debug/probe-reader'), [], { encoding: 'utf8' }), rustValue);
    };
    turbo(['run', 'build', ...filters]);
    checkOutputs('js-one', 'rust-one');
    const unchanged = { TURBO_SCM_BASE: 'HEAD', TURBO_SCM_HEAD: 'HEAD' };
    assert.deepEqual(plan(['--affected'], unchanged), []);
    for (const [path, content, provider, consumer, rustValue] of [
      [js, 'export default "js-two";\n', '@invictus/providers', 'probe-js', 'rust-one'],
      [rust, 'pub const VALUE: &str = "rust-two";\n', 'invictus-providers', 'probe-reader', 'rust-two'],
    ]) {
      const before = plan(filters);
      const env = { TURBO_SCM_BASE: git('rev-parse', 'HEAD'), TURBO_SCM_HEAD: 'HEAD' };
      write(path, content);
      git('commit', '-qm', path, '--', path);
      const affected = plan(['--affected'], env);
      for (const name of [provider, consumer]) {
        const task = affected.find((task) => task.package === name);
        assert.ok(task, `${path} must affect ${name}`);
        assert.notEqual(task.hash, before.find((task) => task.package === name).hash);
      }
      turbo(['run', 'build', '--affected'], env);
      checkOutputs('js-two', rustValue);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cargo fmt --check fails on format drift in a workspace crate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'invictus-cargo-fmt-'));
  try {
    mkdirSync(join(dir, 'crate-a/src'), { recursive: true });
    writeFileSync(join(dir, 'Cargo.toml'), '[workspace]\nresolver = "2"\nmembers = ["crate-a"]\n');
    writeFileSync(
      join(dir, 'crate-a/Cargo.toml'),
      '[package]\nname = "crate-a"\nversion = "0.1.0"\nedition = "2021"\n',
    );
    writeFileSync(join(dir, 'crate-a/src/lib.rs'), 'pub fn   badly_formatted(  x:i32)->i32{x+1}\n');
    const res = spawnSync('cargo', ['fmt', '--all', '--check'], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(res.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
