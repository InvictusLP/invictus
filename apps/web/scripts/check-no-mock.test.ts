import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./check-no-mock.mjs', import.meta.url));
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'invictus-mock-'));
  await mkdir(join(root, 'out/_next'), { recursive: true });
  await writeFile(join(root, 'out/_next/app.js'), 'console.log("terminal")');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const check = (mockMode: string) =>
  spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NEXT_PUBLIC_MOCK_MODE: mockMode },
  });

describe('the command', () => {
  it('still scans when the checkout path has a space', async () => {
    const spaced = await mkdtemp(join(tmpdir(), 'invictus mock '));
    try {
      await mkdir(join(spaced, 'out/_mock'), { recursive: true });
      await copyFile(script, join(spaced, 'check-no-mock.mjs'));
      const result = spawnSync(process.execPath, [join(spaced, 'check-no-mock.mjs')], {
        cwd: spaced,
        encoding: 'utf8',
        env: { ...process.env, NEXT_PUBLIC_MOCK_MODE: 'false' },
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('_mock');
    } finally {
      await rm(spaced, { recursive: true, force: true });
    }
  });
});

describe('a build without the mock', () => {
  it('passes when the export holds no mock', () => {
    expect(check('false').status).toBe(0);
  });

  it('fails when the mock worker is in the export', async () => {
    await mkdir(join(root, 'out/_mock'));
    await writeFile(join(root, 'out/_mock/worker-1.js'), '1');
    const result = check('false');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('_mock');
  });

  it.each(['mockFetch', 'invictus.demo-session', 'demo-signed-'])('fails when a chunk holds %s', async (marker) => {
    await writeFile(join(root, 'out/_next/chunk.js'), `x("${marker}")`);
    const result = check('false');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(marker);
  });

  it('is left alone in a build with the mock', async () => {
    await writeFile(join(root, 'out/_next/chunk.js'), 'mockFetch');
    expect(check('true').status).toBe(0);
  });
});
