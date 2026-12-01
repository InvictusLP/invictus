const encoder = new TextEncoder();

const isAuthorized = async (header, digest) => {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/i.test(digest)) return false;
  const basic = /^Basic ([A-Za-z0-9+/]{68})$/i.exec(header ?? '');
  if (!basic) return false;
  // A 32-byte unpadded base64url string ends with four data bits and two zero bits.
  const credentials = /^preview:([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/.exec(atob(basic[1]));
  if (!credentials) return false;
  const actual = await crypto.subtle.digest('SHA-256', encoder.encode(credentials[1]));
  const expected = Uint8Array.from(digest.match(/../g), (octet) => Number.parseInt(octet, 16));
  return crypto.subtle.timingSafeEqual(actual, expected);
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
  return asset;
};

export const previewWorker = (manifest) => ({
  async fetch(request, env) {
    if (!(await isAuthorized(request.headers.get('authorization'), env.PREVIEW_TOKEN_SHA256))) {
      return new Response(null, {
        status: 401,
        headers: privateHeaders({ 'www-authenticate': 'Basic realm="INVICTUS Preview"' }),
      });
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
