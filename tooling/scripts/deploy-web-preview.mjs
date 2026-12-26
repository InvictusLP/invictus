import { readdir, readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishPreview } from '../../apps/web/cloudflare/publish.mjs';

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
if (process.env.WORKERS_CI_BRANCH !== 'main') throw new Error('The shared preview publishes from main only.');
if (!account || !token) throw new Error('Cloudflare Workers Builds credentials are required.');

const root = fileURLToPath(new URL('../../apps/web/out/', import.meta.url));
const assets = new Map();
for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = resolve(entry.parentPath, entry.name);
  assets.set(`/${relative(root, file)}`, await readFile(file));
}
const manifest = assets.get('/_shells.json');
if (!manifest || !assets.has('/index.html') || ![...assets.keys()].some((path) => path.startsWith('/_mock/'))) {
  throw new Error('Refusing to deploy without a built mock export.');
}

const source = await readFile(new URL('../../apps/web/cloudflare/worker.mjs', import.meta.url), 'utf8');
const worker = `${source}\nexport default previewWorker(${manifest.toString('utf8')});\n`;

const request = async (method, path, data, uploadToken = token) => {
  const headers = new Headers({ authorization: `Bearer ${uploadToken}` });
  if (data && !(data instanceof FormData)) headers.set('content-type', 'application/json');
  const body = !data || data instanceof FormData ? data : JSON.stringify(data);
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  });
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(`Cloudflare ${method} request failed (HTTP ${response.status}).`);
  }
  return result.result;
};

const url = await publishPreview({ request, account, assets, worker });
const asset = [...assets.keys()].find((path) => path.startsWith('/_next/static/') && path.endsWith('.js'));
if (!asset) throw new Error('Mock export has no browser JavaScript.');
for (const path of ['/', asset]) {
  const response = await fetch(new URL(path, url), { redirect: 'manual', signal: AbortSignal.timeout(8_000) });
  if (response.status !== 401 || !response.headers.get('www-authenticate')?.startsWith('Basic ')) {
    throw new Error('Private preview did not challenge a signed-out request.');
  }
}
console.log(`Private web preview deployed and checked at ${url}`);
