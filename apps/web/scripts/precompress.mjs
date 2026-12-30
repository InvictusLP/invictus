// Compress once at export time, with one file in memory. Originals remain available for identity requests.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { compressible } from './encoding.mjs';

let files = 0;
for (const entry of await readdir('out', { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !compressible(entry.name)) continue;
  const path = join(entry.parentPath, entry.name);
  const data = await readFile(path);
  await writeFile(`${path}.br`, brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
  await writeFile(`${path}.gz`, gzipSync(data, { level: 9 }));
  files++;
}
console.log(`Precompressed ${files} files with Brotli 11 and gzip.`);
