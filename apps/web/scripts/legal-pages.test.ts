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
    await page('a.json', { title: 'A', status: 'final', body: [' Text. ', 'Another paragraph.'] });
    expect(await unfinishedPages(root)).toEqual([]);
  });

  it('rejects final pages unless every body entry is nonblank text', async () => {
    await page('blank.json', { status: 'final', body: [''] });
    await page('whitespace.json', { status: 'final', body: ['Text.', ' \t\n'] });
    await page('null.json', { status: 'final', body: [null] });
    await page('mixed.json', { status: 'final', body: ['Text.', 1] });
    await page('not-array.json', { status: 'final', body: 'Text.' });
    await page('pending.json', { status: 'pending', body: ['Text.'] });
    expect(await unfinishedPages(root)).toEqual([
      'blank.json',
      'mixed.json',
      'not-array.json',
      'null.json',
      'pending.json',
      'whitespace.json',
    ]);
  });
});

describe('the command', () => {
  const run = (release: string) =>
    spawnSync(process.execPath, [script, root], {
      encoding: 'utf8',
      env: { ...process.env, RELEASE_BUILD: release },
    });

  it('refuses a release build while a text is pending', async () => {
    await page('risk.json', { title: 'Risk', status: 'pending', body: [] });
    const result = run('true');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('risk.json');
  });

  it('refuses a release build when a final text contains a blank paragraph', async () => {
    await page('risk.json', { title: 'Risk', status: 'final', body: ['Text.', '  '] });
    const result = run('true');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('risk.json');
  });

  it('lets a release build pass when every text is final or hosted', async () => {
    await page('terms.json', { title: 'Terms', status: 'hosted', url: 'https://www.lpinvictus.com/terms' });
    expect(run('true').status).toBe(0);
  });

  it('lets any other build show the pending state', async () => {
    await page('risk.json', { title: 'Risk', status: 'pending', body: [] });
    expect(run('false').status).toBe(0);
  });
});
