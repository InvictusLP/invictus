// Verifies the Cargo workspace metadata and fails closed when tracked .rs files exist without
// workspace membership or Cargo.lock.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const required = ['Cargo.toml', 'rust-toolchain.toml', 'deny.toml'];
  const missing = required.filter((file) => !existsSync(join(root, file)));
  if (missing.length > 0) {
    console.error(`Missing required Rust workspace files: ${missing.join(', ')}`);
    process.exit(1);
  }

  const meta = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], { encoding: 'utf8' });
  if (meta.status !== 0) {
    console.error(`cargo metadata failed:\n${meta.stderr}`);
    process.exit(1);
  }
  const parsed = JSON.parse(meta.stdout);
  const members = parsed.workspace_members ?? [];

  const listed = spawnSync('git', ['ls-files', '--', '*.rs'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (listed.status !== 0) {
    console.error(listed.stderr || 'git ls-files *.rs failed');
    process.exit(2);
  }
  const rustFiles = listed.stdout.split('\n').filter(Boolean);
  if (rustFiles.length > 0) {
    if (members.length === 0) {
      console.error('Tracked .rs files exist but Cargo.toml workspace.members is empty.');
      process.exit(1);
    }
    if (!existsSync(join(root, 'Cargo.lock'))) {
      console.error('Tracked .rs files exist but Cargo.lock is missing.');
      process.exit(1);
    }
  }

  if (parsed.packages.some(({ name }) => name === 'invictus-carbon-events')) {
    const fingerprints = spawnSync('bash', ['packages/protocols/rust/regenerate.sh', '--fingerprints'], {
      stdio: 'inherit',
    });
    if (fingerprints.status !== 0) {
      console.error('Carbon decoder or IDL changed. Regenerate the Solana event readers.');
      process.exit(1);
    }
  }

  console.log(`Rust workspace check passed (${members.length} crates, ${rustFiles.length} tracked .rs files).`);
}
