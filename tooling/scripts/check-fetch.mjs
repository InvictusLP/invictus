// Fails when server code reaches the network without the guarded fetch. A URL INVICTUS does not control is fetched only
// through `packages/providers/src/http/guarded-fetch.ts`; the one other caller is the RPC transport, whose endpoints are
// the operator's own configuration. The browser app is held by its own rules (it calls only the INVICTUS API).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ALLOWED = new Set([
  'packages/providers/src/http/guarded-fetch.ts',
  'packages/chains/src/transport/endpoint.ts',
  'packages/chains/scripts/probe.ts', // a hand-run probe of the operator's own endpoints
]);
const BYPASSES = [
  [/(?<![\w.])fetch\s*\(/, 'a call to fetch'],
  [/\bfrom\s+['"](?:node:)?https?['"]/, 'node:http or node:https'],
  [/\bfrom\s+['"](?:undici|axios|got|ky|node-fetch|cross-fetch|superagent|request)['"]/, 'an HTTP client library'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
];

const listed = spawnSync('git', ['ls-files', '--', 'apps', 'packages', '*.ts', '*.mts'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (listed.status !== 0) {
  console.error(listed.stderr || 'git ls-files failed');
  process.exit(2);
}

const isServerSource = (path) =>
  /\.m?ts$/.test(path) &&
  !/\.(test|spec)\.m?ts$/.test(path) &&
  !/(^|\/)(tests?|e2e|fixtures|fakes|mocks)\//.test(path) &&
  !path.startsWith('apps/web/') &&
  !path.startsWith('packages/ui/') &&
  !path.endsWith('.d.ts');

const hits = [];
for (const path of listed.stdout.split('\n').filter(isServerSource)) {
  if (ALLOWED.has(path)) continue;
  const lines = readFileSync(path, 'utf8').split('\n');
  lines.forEach((line, index) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    for (const [pattern, what] of BYPASSES) if (pattern.test(line)) hits.push(`${path}:${index + 1}: ${what}`);
  });
}

if (hits.length > 0) {
  console.error(`Network calls that bypass the guarded fetch:\n${hits.join('\n')}`);
  process.exit(1);
}
console.log('Every outside call goes through the guarded fetch.');
