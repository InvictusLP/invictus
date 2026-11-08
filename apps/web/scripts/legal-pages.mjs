// A production build (no mock) ships no legal page whose text is still pending legal review: every file of
// `src/content/legal/` must have the status `final` and a body. A local or dev build shows the pending state.
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIRECTORY = fileURLToPath(new URL('../src/content/legal/', import.meta.url));

/** The names of the legal pages in `directory` that are not final or have no text. */
export async function unfinishedPages(directory = DIRECTORY) {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.json')).sort();
  const unfinished = [];
  for (const name of names) {
    const page = JSON.parse(await readFile(join(directory, name), 'utf8'));
    if (page.status !== 'final' || !Array.isArray(page.body) || page.body.length === 0) unfinished.push(name);
  }
  return unfinished;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.NEXT_PUBLIC_MOCK_MODE !== 'false') {
    console.log('Legal check skipped: this build is not a production build.');
  } else {
    const unfinished = await unfinishedPages();
    if (unfinished.length > 0)
      throw new Error(`A production build ships no legal text pending review:\n${unfinished.join('\n')}`);
    console.log('Legal check: every legal page is final.');
  }
}
