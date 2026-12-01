import { createRemoteJWKSet, jwtVerify } from 'jose';

const accessHeader = 'cf-access-jwt-assertion';
let accessKeys;

const isAuthorized = async (request, { ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: audience }) => {
  const token = request.headers.get(accessHeader);
  if (!token || !audience || !/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(issuer)) {
    return false;
  }
  if (accessKeys?.issuer !== issuer) {
    // The operator's Access tenant owns this endpoint. The request and JWT cannot change it.
    accessKeys = { issuer, jwks: createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer)) };
  }
  try {
    await jwtVerify(token, accessKeys.jwks, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp'] });
    return true;
  } catch {
    return false;
  }
};

const privateHeaders = (source) => {
  const headers = new Headers(source);
  headers.set('cache-control', 'private, no-store');
  headers.delete('cdn-cache-control');
  headers.delete('cloudflare-cdn-cache-control');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('x-robots-tag', 'noindex');
  return headers;
};

const assetRequest = (url, request) => {
  const asset = new Request(url, request);
  asset.headers.delete('authorization');
  asset.headers.delete(accessHeader);
  asset.headers.delete('cookie');
  return asset;
};

export const previewWorker = (manifest) => ({
  async fetch(request, env) {
    if (!(await isAuthorized(request, env))) {
      return new Response(null, { status: 403, headers: privateHeaders() });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: privateHeaders({ allow: 'GET, HEAD' }) });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const route = manifest.shells.find(({ prefix }) => path.startsWith(prefix) && path !== prefix);
    const last = path.slice(path.lastIndexOf('/') + 1);
    const file = route ? `${route.shell}${last.endsWith('.txt') ? last : 'index.html'}` : path;
    const page = file.replace(/(^|\/)index\.html$/, '$1');
    const directory = page.endsWith('/') ? page : `${page}/`;
    const canonical = Object.hasOwn(manifest.pages, page) ? page : directory;
    const pageHeaders = Object.hasOwn(manifest.pages, canonical) ? manifest.pages[canonical] : undefined;
    url.pathname = pageHeaders && canonical.endsWith('/') ? `${canonical}index.html` : file;

    try {
      let asset = await env.ASSETS.fetch(assetRequest(url, request));
      const notFound = asset.status === 404;
      if (notFound) {
        url.pathname = '/404.html';
        asset = await env.ASSETS.fetch(assetRequest(url, request));
      }

      const headers = new Headers(asset.headers);
      for (const [name, value] of Object.entries((notFound ? manifest.pages['/404.html'] : pageHeaders) ?? {})) {
        headers.set(name, value);
      }
      return new Response(request.method === 'HEAD' ? null : asset.body, {
        status: notFound ? 404 : asset.status,
        headers: privateHeaders(headers),
      });
    } catch {
      return new Response(null, { status: 502, headers: privateHeaders() });
    }
  },
});
