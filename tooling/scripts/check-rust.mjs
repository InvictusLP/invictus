// Verifies the pinned Rust toolchain, Dependabot cargo cooldown, cargo-deny policy, workspace
// consistency, and that Rust tests never trust live network fixtures.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments } from './check-fetch.mjs';

const TEST_NETWORK_GUARDS = [
  [
    'named',
    /https?:\/\/(?!127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0|example\.(?:com|org|net)\b)/i,
    'non-loopback HTTP(S) URL in Rust test',
  ],
  ['code', /\b(?:reqwest|ureq|surf)::|hyper::Client\b/, 'HTTP client in Rust test'],
  [
    'named',
    /\b(?:TcpStream|UdpSocket)::connect\s*\(\s*"(?!127\.0\.0\.1:|localhost:|\[::1\]:)/,
    'non-loopback socket connect in Rust test',
  ],
];

/** Returns any live-network or untrusted-URL violations found in Rust test source text. */
export function rustTestNetworkViolations(text) {
  const views = { code: withoutComments(text, true), named: withoutComments(text) };
  return TEST_NETWORK_GUARDS.filter(([view, pattern]) => pattern.test(views[view])).map(([, , what]) => what);
}

/** Validates rust-toolchain.toml pins an exact semver version with rustfmt and clippy. */
export function checkToolchainToml(text) {
  const errors = [];
  if (!/^\s*channel\s*=\s*"\d+\.\d+\.\d+"\s*$/m.test(text)) {
    errors.push('rust-toolchain.toml must pin an exact semver channel (e.g. "1.96.1")');
  }
  for (const component of ['rustfmt', 'clippy']) {
    if (!new RegExp(`"${component}"`).test(text)) {
      errors.push(`rust-toolchain.toml must include component "${component}"`);
    }
  }
  return errors;
}

/** Validates .github/dependabot.yml configures cargo updates with at least a 7-day cooldown. */
export function checkDependabotCargo(text) {
  const match = text.match(/-\s+package-ecosystem:\s*cargo\b[\s\S]*?(?=\n\s*-\s+package-ecosystem:|\s*$)/);
  if (!match) return ['.github/dependabot.yml is missing package-ecosystem: cargo'];
  const cooldown = match[0].match(/cooldown:\s*\n\s*default-days:\s*(\d+)/);
  if (!cooldown) return ['.github/dependabot.yml cargo ecosystem is missing cooldown.default-days'];
  if (Number(cooldown[1]) < 7) return [`.github/dependabot.yml cargo cooldown (${cooldown[1]}) must be >= 7 days`];
  return [];
}

/** Validates deny.toml enforces license allowlist, wildcards, and source restrictions. */
export function checkDenyToml(text) {
  const errors = [];
  for (const section of ['[advisories]', '[bans]', '[sources]', '[licenses]']) {
    if (!text.includes(section)) errors.push(`deny.toml is missing ${section}`);
  }
  for (const rule of ['wildcards = "deny"', 'unknown-registry = "deny"', 'unknown-git = "deny"']) {
    if (!text.includes(rule)) errors.push(`deny.toml must set ${rule}`);
  }
  return errors;
}

const MUST_CATCH = [
  'let url = "https://eth.llamarpc.com";',
  'let res = reqwest::get("http://127.0.0.1:8545").await;',
  'TcpStream::connect("10.0.0.5:8545").unwrap();',
];
const MUST_PASS = [
  '// let url = "https://eth.llamarpc.com";',
  'let url = "http://127.0.0.1:8545";',
  'let addr = "http://localhost:8545";',
  'TcpStream::connect("127.0.0.1:8545").unwrap();',
];

for (const sample of MUST_CATCH) {
  if (rustTestNetworkViolations(sample).length === 0) {
    console.error(`check-rust self-test: not caught: ${JSON.stringify(sample)}`);
    process.exit(2);
  }
}
for (const sample of MUST_PASS) {
  if (rustTestNetworkViolations(sample).length > 0) {
    console.error(`check-rust self-test: wrongly caught: ${JSON.stringify(sample)}`);
    process.exit(2);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const required = ['Cargo.toml', 'rust-toolchain.toml', 'deny.toml', '.github/dependabot.yml'];
  const missing = required.filter((file) => !existsSync(join(root, file)));
  if (missing.length > 0) {
    console.error(`Missing required Rust workspace/policy files: ${missing.join(', ')}`);
    process.exit(1);
  }

  const errors = [
    ...checkToolchainToml(readFileSync(join(root, 'rust-toolchain.toml'), 'utf8')),
    ...checkDenyToml(readFileSync(join(root, 'deny.toml'), 'utf8')),
    ...checkDependabotCargo(readFileSync(join(root, '.github/dependabot.yml'), 'utf8')),
  ];

  const cargoToml = readFileSync(join(root, 'Cargo.toml'), 'utf8');
  if (!cargoToml.includes('[workspace]')) errors.push('Cargo.toml must define [workspace]');

  const listed = spawnSync('git', ['ls-files', '--', '*.rs'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (listed.status !== 0) {
    console.error(listed.stderr || 'git ls-files *.rs failed');
    process.exit(2);
  }
  const rustFiles = listed.stdout.split('\n').filter(Boolean);
  if (rustFiles.length > 0) {
    const meta = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], { encoding: 'utf8' });
    if (meta.status !== 0) {
      errors.push(`cargo metadata failed: ${meta.stderr}`);
    } else {
      const parsed = JSON.parse(meta.stdout);
      if ((parsed.workspace_members ?? []).length === 0) {
        errors.push('Tracked .rs files exist but Cargo.toml workspace.members is empty');
      }
    }
    for (const file of rustFiles) {
      const source = readFileSync(join(root, file), 'utf8');
      const isTest = /(^|\/)tests\//.test(file) || /#\[(cfg\(test\)|test|tokio::test)\]/.test(source);
      if (!isTest) continue;
      for (const what of rustTestNetworkViolations(source)) {
        errors.push(`${file}: ${what}`);
      }
    }
  }

  if (errors.length > 0) {
    console.error(`Rust CI policy check failed:\n${errors.join('\n')}`);
    process.exit(1);
  }
  console.log(`Rust CI policy check passed (${rustFiles.length} tracked .rs files).`);
}
