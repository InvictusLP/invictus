// After `next build`: writes `out/_shells.json`, what the edge needs to serve the export: the shell of each path
// prefix, and the headers of every page with the hashes of its own inline scripts. The preview serves by it, and so
// must the proxy in front of the app.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { originOf } from '../src/lib/origins.mjs';
import { legalRoutes } from '../src/lib/routes.ts';
import { headersOf, inlineScriptHashes, SHELLS } from './shells.mjs';

// A production build (no mock) names its own origin, or every link preview would point at localhost.
if (process.env.NEXT_PUBLIC_MOCK_MODE === 'false' && !originOf(process.env.NEXT_PUBLIC_SITE_ORIGIN))
  throw new Error('NEXT_PUBLIC_SITE_ORIGIN must be the https origin of a production build.');

const root = 'out';
const pages = {};
for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
  const file = join(entry.parentPath, entry.name);
  const path = `/${relative(root, file).split(sep).join('/')}`.replace(/(^|\/)index\.html$/, '$1');
  let html = await readFile(file, 'utf8');
  // These static documents have no client controls. Keep the server HTML, CSS and metadata, without
  // downloading the router, hydration runtime or RSC payload. Fail if a future page needs hydration.
  if (legalRoutes.some((route) => path === `${route}/`)) {
    html = html.replace(
      /<script\b[^>]*>[\s\S]*?<\/script>|<link\b[^>]*(?:as="script"|rel="modulepreload")[^>]*>/gi,
      '',
    );
    if (
      !html.includes('<h1') ||
      /<(?:form|input|textarea|button|select|script)\b|<[^>]+\shidden[^>]*>\s*<(?![!/])/i.test(html)
    )
      throw new Error(`Expected a static legal document at ${path}`);
    await writeFile(file, html);
  }
  pages[path] = headersOf(inlineScriptHashes(html), process.env);
}
await writeFile(join(root, '_shells.json'), `${JSON.stringify({ shells: SHELLS, pages }, null, 2)}\n`);
console.log(`Shells: ${Object.keys(pages).length} pages with their headers in ${root}/_shells.json`);
