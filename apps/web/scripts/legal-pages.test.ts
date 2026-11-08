import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unfinishedPages } from './legal-pages.mjs';

const script = fileURLToPath(new URL('./legal-pages.mjs', import.meta.url));
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'invictus-legal-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const page = (name: string, content: object) => writeFile(join(root, name), JSON.stringify(content));

describe('the legal pages of a production build', () => {
  it('lists a page that is pending or has no text', async () => {
    await page('a.json', { title: 'A', status: 'final', body: ['Text.'] });
    await page('b.json', { title: 'B', status: 'pending', body: [] });
    await page('c.json', { title: 'C', status: 'final', body: [] });
    await page('d.json', { title: 'D', status: 'hosted', url: 'https://example.org/terms' });
    await page('e.json', { title: 'E', status: 'hosted', url: 'https://www.lpinvictus.com/terms' });
    expect(await unfinishedPages(root)).toEqual(['b.json', 'c.json', 'd.json']);
  });

  it('is empty when every page is final', async () => {
    await page('a.json', { title: 'A', status: 'final', body: ['Text.'] });
    expect(await unfinishedPages(root)).toEqual([]);
  });
});

describe('the command', () => {
  const run = (mockMode: string) =>
    spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { ...process.env, NEXT_PUBLIC_MOCK_MODE: mockMode },
    });

  it('refuses a production build while the repository holds a pending text', () => {
    const result = run('false');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('risk.json');
    expect(result.stderr).not.toContain('terms.json');
  });

  it('lets a local build show the pending state', () => {
    expect(run('true').status).toBe(0);
  });
});
