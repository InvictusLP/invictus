// Fails when server code reaches the network without the guarded fetch. A URL INVICTUS does not control is fetched only
// through `packages/providers/src/http/guarded-fetch.ts`; the one other caller is the RPC transport, whose endpoints are
// the operator's own configuration. The browser app is held by its own rules (it calls only the INVICTUS API).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ALLOWED = new Set([
  'packages/providers/src/http/guarded-fetch.ts',
  'packages/chains/src/transport/endpoint.ts',
  'apps/telegram/src/api/client.ts', // the api's internal listener, the operator's own configuration on the private network
  'apps/telegram/src/delivery/telegram.ts', // Telegram's Bot API at its fixed origin; the token never reaches a log
  'packages/chains/scripts/probe.ts', // a hand-run probe of the operator's own endpoints
  'packages/providers/src/http/ip-ranges.ts', // `node:net` for address ranges only; it opens no connection
  'apps/console/src/settings.ts', // `node:net` for the address allowlist's ranges only; it opens no connection
  'packages/observability/src/probes.ts', // `node:http` for the probe server only; it opens no outbound connection
]);
const CLIENTS = 'undici|axios|got|ky|node-fetch|cross-fetch|superagent|request|http2|net|tls';
// Each pattern runs over the whole text, so a call or an import split over lines is found too. `code` has comments and
// the inside of strings blanked (a string that holds `fetch(` is no call); `named` keeps strings, for module names.
const BYPASSES = [
  ['code', /(?<![\w$.])(?:(?:globalThis|window|self|global)\s*\.\s*)?fetch\s*\(/, 'a call to fetch'],
  ['named', /(?:globalThis|window|self|global)\s*\[\s*['"`]fetch['"`]\s*\]/, 'fetch by a computed name'],
  [
    'named',
    new RegExp(`(?:\\bfrom|\\bimport|\\brequire)\\s*\\(?\\s*['"\`](?:node:)?(?:https?|${CLIENTS})['"\`]`),
    'an HTTP client or socket module',
  ],
  ['code', /\bXMLHttpRequest\b/, 'XMLHttpRequest'],
];

/** The text with its comments replaced by spaces (line breaks kept), and the inside of strings too when asked. */
export function withoutComments(text, blankStrings = false) {
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (quote) {
      const keep = (c) => (blankStrings && c !== quote && c !== '\n' ? ' ' : c);
      if (char === '\\') out += keep(char) + keep(text[++i] ?? '');
      else if (char === quote) {
        out += char;
        quote = '';
      } else out += keep(char);
    } else if (char === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop - 1;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
    } else {
      if (char === '"' || char === "'" || char === '`') quote = char;
      out += char;
    }
  }
  return out;
}

/** What the text does that bypasses the guarded fetch, by description. */
export const bypassesIn = (text) => {
  const views = {
    code: withoutComments(text, true),
    // Only the inbound listener and its request type. Additional HTTP imports still go through BYPASSES.
    named: withoutComments(text).replace(
      /^ *import \{ createServer, type IncomingMessage \} from ['"]node:http['"];? *$/gm,
      '',
    ),
  };
  return BYPASSES.filter(([view, pattern]) => pattern.test(views[view])).map(([, , what]) => what);
};

// The forms the check must catch and must not: run on every start, so the patterns cannot rot unseen.
const MUST_CATCH = [
  'fetch(url)',
  'fetch\n(url)',
  'globalThis.fetch(url)',
  'window . fetch (url)',
  "globalThis['fetch'](url)",
  "import https from 'node:https'",
  "import {\n request\n} from\n'node:http'",
  "const h = await import('node:https')",
  "const h = require('http')",
  "import got from 'got'",
  "import net from 'node:net'",
  "import { createServer, request, type IncomingMessage } from 'node:http'",
  "import { createServer, type IncomingMessage } from 'node:http';\nconst h = require('node:http')",
  'new XMLHttpRequest()',
];
const MUST_PASS = [
  '// fetch(url)',
  '/* fetch(\n url) */',
  'deps.fetch(url)',
  "const text = 'fetch(url)';",
  'await guardedFetch(url)',
  "import { createServer, type IncomingMessage } from 'node:http';",
  "const u = 'https://example.com'; // fetch(u)",
];
for (const sample of MUST_CATCH)
  if (bypassesIn(sample).length === 0) {
    console.error(`check-fetch self-test: not caught: ${JSON.stringify(sample)}`);
    process.exit(2);
  }
for (const sample of MUST_PASS)
  if (bypassesIn(sample).length > 0) {
    console.error(`check-fetch self-test: wrongly caught: ${JSON.stringify(sample)}`);
    process.exit(2);
  }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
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
    for (const what of bypassesIn(readFileSync(path, 'utf8'))) hits.push(`${path}: ${what}`);
  }

  if (hits.length > 0) {
    console.error(`Network calls that bypass the guarded fetch:\n${hits.join('\n')}`);
    process.exit(1);
  }
  console.log('Every outside call goes through the guarded fetch.');
}
