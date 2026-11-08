// A release build (`RELEASE_BUILD=true`) ships no legal page whose text is still pending legal review: every file of
// `src/content/legal/` is `final` with a body, or `hosted` with an https address on the site's own domain. Any other build shows the pending state.
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadReleaseEnv } from './release-env.mjs';

const DIRECTORY = fileURLToPath(new URL('../src/content/legal/', import.meta.url));
/** The directory to check may be given as the first argument; a test uses it. */

/** The names of the legal pages in `directory` that are not final or have no text. */
export async function unfinishedPages(directory = DIRECTORY) {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.json')).sort();
  const unfinished = [];
  for (const name of names) {
    const page = JSON.parse(await readFile(join(directory, name), 'utf8'));
    const final =
      page.status === 'final' &&
      Array.isArray(page.body) &&
      page.body.length > 0 &&
      page.body.every((paragraph) => typeof paragraph === 'string' && paragraph.trim().length > 0);
    const hosted = page.status === 'hosted' && /^https:\/\/(www\.)?lpinvictus\.com\/[a-z-]+$/.test(page.url ?? '');
    if (!final && !hosted) unfinished.push(name);
  }
  return unfinished;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadReleaseEnv();
  if (process.env.RELEASE_BUILD !== 'true') {
    console.log('Legal check skipped: this is not a release build.');
  } else {
    const unfinished = await unfinishedPages(process.argv[2] ?? DIRECTORY);
    if (unfinished.length > 0)
      throw new Error(`A release build ships no legal text pending review:\n${unfinished.join('\n')}`);
    console.log('Legal check: every legal page is final.');
  }
}
