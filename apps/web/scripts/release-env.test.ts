import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'invictus-release-'));
  await mkdir(join(root, 'scripts'));
  await mkdir(join(root, 'src/lib'), { recursive: true });
  await mkdir(join(root, 'src/content/legal'), { recursive: true });
  for (const name of ['release-env.mjs', 'legal-pages.mjs', 'security-txt.mjs']) {
    await copyFile(new URL(name, import.meta.url), join(root, 'scripts', name));
  }
  await copyFile(new URL('../src/lib/origins.mjs', import.meta.url), join(root, 'src/lib/origins.mjs'));
  env = { ...process.env };
  for (const key of ['RELEASE_BUILD', 'SECURITY_CONTACT', 'SECURITY_EXPIRES', 'NEXT_PUBLIC_SITE_ORIGIN']) {
    delete env[key];
  }
  await writeFile(join(root, 'src/content/legal/risk.json'), JSON.stringify({ status: 'pending' }));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const run = (name: string) =>
  spawnSync(process.execPath, [join(root, 'scripts', name)], {
    cwd: join(root, 'scripts'), // Loading must be relative to the app, independent of cwd.
    env,
    encoding: 'utf8',
  });
const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const configure = (release = 'true') =>
  writeFile(
    join(root, '.env.local'),
    `RELEASE_BUILD=${release}\nSECURITY_CONTACT="mailto:local@example.org"\nSECURITY_EXPIRES=${expires}\nNEXT_PUBLIC_SITE_ORIGIN=https://example.org\n`,
  );

describe('standalone release settings', () => {
  it('enforces legal validation from .env.local and accepts finalized pages', async () => {
    await configure();
    const result = run('legal-pages.mjs');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('risk.json');
    await writeFile(join(root, 'src/content/legal/risk.json'), JSON.stringify({ status: 'final', body: ['Text.'] }));
    expect(run('legal-pages.mjs').status).toBe(0);
  });

  it.each(['true', 'false'])('writes configured security.txt with RELEASE_BUILD=%s', async (release) => {
    await configure(release);
    expect(run('security-txt.mjs').status).toBe(0);
    const text = await readFile(join(root, 'scripts/out/.well-known/security.txt'), 'utf8');
    expect(text).toContain('Contact: mailto:local@example.org\n');
    expect(text).toContain(`Expires: ${expires}\n`);
    expect(text).toContain('Canonical: https://example.org/.well-known/security.txt\n');
  });

  it('preserves explicit release and security settings over local settings', async () => {
    await configure();
    env.RELEASE_BUILD = 'false';
    env.SECURITY_CONTACT = 'mailto:external@example.org';
    env.SECURITY_EXPIRES = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    env.NEXT_PUBLIC_SITE_ORIGIN = 'https://external.example.org';
    expect(run('legal-pages.mjs').stdout).toContain('Legal check skipped');
    expect(run('security-txt.mjs').status).toBe(0);
    const text = await readFile(join(root, 'scripts/out/.well-known/security.txt'), 'utf8');
    expect(text).toContain('Contact: mailto:external@example.org\n');
    expect(text).toContain(`Expires: ${env.SECURITY_EXPIRES}\n`);
    expect(text).toContain('Canonical: https://external.example.org/.well-known/security.txt\n');
  });

  it('preserves an explicitly empty contact and fails the release', async () => {
    await configure();
    env.SECURITY_CONTACT = '';
    const result = run('security-txt.mjs');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('SECURITY_CONTACT');
  });

  it('allows absent local settings and still enforces explicit release requirements', () => {
    expect(run('legal-pages.mjs').status).toBe(0);
    expect(run('security-txt.mjs').stdout).toContain('security.txt skipped');
    env.RELEASE_BUILD = 'true';
    expect(run('legal-pages.mjs').status).not.toBe(0);
    expect(run('security-txt.mjs').status).not.toBe(0);
  });

  it('fails when the local settings file cannot be read', async () => {
    await mkdir(join(root, '.env.local'));
    expect(run('legal-pages.mjs').status).not.toBe(0);
    expect(run('security-txt.mjs').status).not.toBe(0);
  });
});
