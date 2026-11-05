// After `next build`: a build without the mock (`NEXT_PUBLIC_MOCK_MODE=false`) must not carry any of it. Fails when the
// export holds the mock worker, a mock module or the sample session; a build with the mock is left alone.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Text only the mock and the sample session contain; each is gone from a build whose bundler folded the mock away. */
export const MOCK_MARKERS = [
  '/_mock/worker-',
  '__mock/manifest',
  'mockFetch',
  'mockLiveTransport',
  'invictus.demo-session',
  'demo-signed-',
  'demo-wallet-',
];

/** The files of `root` that hold the mock, or an empty list. */
export async function mockFiles(root) {
  const found = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const file = join(entry.parentPath, entry.name);
    if (entry.isDirectory() && entry.name === '_mock') found.push(file);
    if (!entry.isFile() || !/\.(js|html|txt|json|map)$/.test(entry.name)) continue;
    const text = await readFile(file, 'utf8');
    const marker = MOCK_MARKERS.find((candidate) => text.includes(candidate));
    if (marker) found.push(`${file} (${marker})`);
  }
  return found;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  if (process.env.NEXT_PUBLIC_MOCK_MODE !== 'false') {
    console.log('Mock check skipped: this build has the mock.');
  } else {
    const found = await mockFiles('out');
    if (found.length > 0) throw new Error(`A build without the mock ships mock code:\n${found.join('\n')}`);
    console.log('Mock check: no mock or sample session code in out/.');
  }
}
