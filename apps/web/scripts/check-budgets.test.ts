import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { expect, it } from 'vitest';

const script = fileURLToPath(new URL('./check-budgets.mjs', import.meta.url));

it('checks each route and counts a preloaded script once, excluding legacy code', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'web budget '));
  try {
    const out = join(cwd, 'out');
    await mkdir(join(out, '_next/static'), { recursive: true });
    await mkdir(join(out, 'pool'));
    await writeFile(join(out, '_shells.json'), JSON.stringify({ pages: { '/': {}, '/pool/': {} } }));
    const shell = '<script src="/_next/static/base.js"></script>';
    await writeFile(join(out, 'index.html'), shell);
    await writeFile(
      join(out, 'pool/index.html'),
      shell +
        '<link rel="preload" as="script" href="/_next/static/base.js"><script nomodule src="/_next/static/legacy.js"></script>',
    );
    const check = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
    const chunk = join(out, '_next/static/base.js.br');
    await writeFile(chunk, brotliCompressSync(randomBytes(210000).toString('base64')));
    const pass = check();
    expect(pass.status, pass.stderr).toBe(0);
    await writeFile(join(out, 'pool/index.html'), `${shell}<script src="/_next/static/extra.js"></script>`);
    await writeFile(join(out, '_next/static/extra.js.br'), brotliCompressSync(randomBytes(250000).toString('base64')));
    const fail = check();
    expect(fail.status).toBe(1);
    expect(fail.stderr).toContain('/pool/ exceeds');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
