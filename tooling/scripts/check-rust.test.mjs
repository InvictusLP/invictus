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

function changesFor(files, carbon = false) {
  const dir = mkdtempSync(join(tmpdir(), 'invictus-changes-'));
  try {
    const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    writeFileSync(join(dir, 'README.md'), 'init\n');
    if (carbon) {
      mkdirSync(join(dir, 'packages/protocols/rust'), { recursive: true });
      writeFileSync(join(dir, 'packages/protocols/rust/Cargo.toml'), '');
    }
    git(['add', '.']);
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

test('Carbon regeneration needs a crate and a generator, IDL or generated source change', () => {
  const inputs = [
    '.github/actions/setup/action.yml',
    '.nvmrc',
    'packages/protocols/rust/regenerate.sh',
    'packages/protocols/rust/decoder.sha256',
    'packages/protocols/rust/src/generated/clmm.rs',
    'packages/protocols/src/raydium/idl/clmm.json',
    'packages/protocols/tests/solana-idl.ts',
  ];
  for (const file of inputs) {
    const changes = changesFor([file], true);
    assert.equal(changes.rust, 'true');
    assert.equal(changes.carbon, 'true');
  }
  assert.equal(changesFor(['packages/protocols/src/raydium/idl/clmm.json']).carbon, 'false');
  assert.equal(changesFor(['packages/core/src/example.ts'], true).carbon, 'false');
  assert.equal(changesFor(['apps/indexer-evm/src/main.rs'], true).carbon, 'false');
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
