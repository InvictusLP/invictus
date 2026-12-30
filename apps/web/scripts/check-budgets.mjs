// Check the modern browser's startup scripts in each export, once per URL even if preloaded.
// Measure the exact Brotli files served by the image. The browser profile also captures chunks fetched during hydration.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Shipped bytes plus 3%, rounded up per route. A new export needs an explicit budget before it can ship.
const budgets = new Map(
  Object.entries({
    '/': 323507,
    '/404/': 0,
    '/404.html': 0,
    '/_not-found/': 0,
    '/alerts/': 290333,
    '/demo/': 121352,
    '/design/': 273504,
    '/legal/risk/': 0,
    '/legal/terms/': 0,
    '/pool/': 386340,
    '/portfolio/': 348705,
    '/positions/': 329364,
    '/preview/': 194093,
    '/privacy/': 0,
    '/rewards/': 314240,
    '/risk/': 0,
    '/settings/': 304706,
    '/share/': 276994,
    '/terms/': 0,
    '/token/': 276992,
    '/wallet/': 276991,
    '/welcome/': 277805,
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
    if (!sizes.has(path)) sizes.set(path, statSync(join('out', `${path}.br`)).size);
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
