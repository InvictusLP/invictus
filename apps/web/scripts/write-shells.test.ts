import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./write-shells.mjs', import.meta.url));
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'invictus-shells-'));
  await mkdir(join(root, 'out'));
  await writeFile(join(root, 'out/index.html'), '<script>boot()</script>');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const build = (origin: string, mockMode = 'false') =>
  spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NEXT_PUBLIC_SITE_ORIGIN: origin, NEXT_PUBLIC_MOCK_MODE: mockMode },
  });

describe('production site origin', () => {
  it.each([
    '',
    'https://',
    'https://[invalid]',
    'https://example.com:invalid',
    'http://example.com',
    'https:/example.com',
    '//example.com',
    'https://example.com/path',
    'https://example.com?query=1',
    'https://example.com#fragment',
    'https://user:pass@example.com',
  ])('rejects %s before writing the manifest', async (origin) => {
    const result = build(origin);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('NEXT_PUBLIC_SITE_ORIGIN must be the https origin');
    await expect(readFile(join(root, 'out/_shells.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['https://example.com', ' https://example.com/ ', 'https://example.com:8443'])(
    'writes the manifest with the valid origin %s',
    async (origin) => {
      expect(build(origin).status).toBe(0);
      const manifest = JSON.parse(await readFile(join(root, 'out/_shells.json'), 'utf8'));
      expect(manifest.pages['/']['content-security-policy']).toContain('sha256-');
    },
  );

  it('allows mock builds without a site origin', () => {
    expect(build('', 'true').status).toBe(0);
  });
});
