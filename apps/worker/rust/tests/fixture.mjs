import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

export function fixture(path, output) {
  if (process.argv[2] === '--regenerate') {
    writeFileSync(path, output);
    return;
  }
  const parse = (text) => (path.pathname.endsWith('.json') ? JSON.parse(text) : text.replaceAll('\r\n', '\n'));
  assert.deepStrictEqual(parse(output), parse(readFileSync(path, 'utf8')), path.pathname);
}
