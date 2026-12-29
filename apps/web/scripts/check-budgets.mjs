// Check the modern browser's startup scripts in each export, once per URL even if preloaded.
// Use the same Brotli quality as the preview. The browser profile also captures chunks fetched during hydration.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

// Bytes, rounded up per route. A new export needs an explicit budget before it can ship.
const budgets = new Map(
  Object.entries({
    '/': 450000,
    '/404/': 390000,
    '/404.html': 390000,
    '/_not-found/': 390000,
    '/alerts/': 410000,
    '/demo/': 145000,
    '/design/': 395000,
    '/legal/risk/': 0,
    '/legal/terms/': 0,
    '/pool/': 515000,
    '/portfolio/': 470000,
    '/positions/': 455000,
    '/preview/': 400000,
    '/privacy/': 0,
    '/rewards/': 435000,
    '/risk/': 0,
    '/settings/': 425000,
    '/share/': 395000,
    '/terms/': 0,
    '/token/': 395000,
    '/wallet/': 395000,
    '/welcome/': 395000,
  }),
);
const sizes = new Map();
const manifest = JSON.parse(readFileSync('out/_shells.json', 'utf8'));
const routes = Object.keys(manifest.pages);
if (!routes.includes('/')) throw new Error('No Discover shell to check');

for (const route of routes.sort()) {
  const html = readFileSync(join('out', route, route.endsWith('/') ? 'index.html' : ''), 'utf8');
  const scripts = new Set();
  for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    if (/\bnomodule\b/i.test(tag)) continue;
    if (tag.startsWith('<link') && !/\bas="script"|\brel="modulepreload"/.test(tag)) continue;
    const url = tag.match(/\b(?:src|href)="([^"]+)"/)?.[1];
    if (!url) continue;
    if (!url.startsWith('/_next/static/')) throw new Error(`Unexpected startup script on ${route}`);
    scripts.add(url.split('?')[0]);
  }
  if (!scripts.size && budgets.get(route) !== 0) throw new Error(`No startup scripts found for ${route}`);
  let bytes = 0;
  for (const path of scripts) {
    if (!sizes.has(path)) {
      const script = readFileSync(join('out', path));
      sizes.set(path, brotliCompressSync(script, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length);
    }
    bytes += sizes.get(path);
  }
  const budget = budgets.get(route);
  if (budget === undefined) throw new Error(`Missing JavaScript budget for ${route}`);
  console.log(route, bytes, 'of', budget, 'B');
  if (bytes > budget) {
    console.error(`${route} exceeds its JavaScript budget by ${bytes - budget} compressed bytes`);
    process.exitCode = 1;
  }
}
