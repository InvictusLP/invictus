import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { checkDenyToml, checkDependabotCargo, checkToolchainToml, rustTestNetworkViolations } from './check-rust.mjs';

const CHANGES_SH = resolve('tooling/scripts/changes.sh');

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
});

test('rust-toolchain.toml rejects unpinned channels and missing components', () => {
  assert.equal(checkToolchainToml('[toolchain]\nchannel = "1.96.1"\ncomponents = ["rustfmt", "clippy"]\n').length, 0);
  assert.ok(checkToolchainToml('[toolchain]\nchannel = "stable"\ncomponents = ["rustfmt", "clippy"]\n').length > 0);
  assert.ok(checkToolchainToml('[toolchain]\nchannel = "1.96.1"\ncomponents = ["rustfmt"]\n').length > 0);
});

test('dependabot cargo config requires at least a 7-day cooldown', () => {
  const valid = 'updates:\n  - package-ecosystem: cargo\n    cooldown:\n      default-days: 7\n';
  const tooShort = 'updates:\n  - package-ecosystem: cargo\n    cooldown:\n      default-days: 3\n';
  assert.equal(checkDependabotCargo(valid).length, 0);
  assert.ok(checkDependabotCargo(tooShort).length > 0);
  assert.ok(checkDependabotCargo('updates:\n  - package-ecosystem: npm\n').length > 0);
});

test('deny.toml requires strict supply-chain rules', () => {
  assert.ok(checkDenyToml('[licenses]\nallow = ["MIT"]\n').length > 0);
});

test('rust test network guard catches live URLs and HTTP clients while allowing loopback fixtures', () => {
  assert.ok(rustTestNetworkViolations('let u = "https://mainnet.example-rpc.org";').length > 0);
  assert.ok(rustTestNetworkViolations('let r = reqwest::Client::new();').length > 0);
  assert.equal(rustTestNetworkViolations('let u = "http://127.0.0.1:8545";').length, 0);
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
