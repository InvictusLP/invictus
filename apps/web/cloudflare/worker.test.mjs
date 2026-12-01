import assert from 'node:assert/strict';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, test, vi } from 'vitest';
import { previewWorker } from './worker.mjs';

const issuer = 'https://reviewers.cloudflareaccess.com';
const audience = 'preview-audience';
const key = await generateKeyPair('RS256', { extractable: true });
const otherKey = await generateKeyPair('RS256');
const publicJwk = await exportJWK(key.publicKey);
const keyEndpoint = vi.fn(async (url) => {
  assert.equal(String(url), `${issuer}/cdn-cgi/access/certs`);
  return Response.json({ keys: [{ ...publicJwk, kid: 'reviewer-key' }] });
});
beforeAll(() => vi.stubGlobal('fetch', keyEndpoint));
afterAll(() => vi.unstubAllGlobals());

const manifest = {
  shells: [{ prefix: '/pool/', shell: '/pool/' }],
  pages: {
    '/': { 'content-security-policy': "script-src 'self'" },
    '/pool/': { 'content-security-policy': "script-src 'self' 'sha256-test'" },
    '/404.html': { 'content-security-policy': "default-src 'none'" },
  },
};
const worker = previewWorker(manifest);

const sign = ({ iss = issuer, aud = audience, expires = '1h', signer = key.privateKey } = {}) =>
  new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid: 'reviewer-key' })
    .setIssuer(iss)
    .setAudience(aud)
    .setExpirationTime(expires)
    .sign(signer);
const valid = await sign();
const deepPath = '/pool/ethereum/pancake/v3/main/0x07bec4f2d2de69b36876ed56b0733c86f2b06634';
const scriptPath = '/_next/static/example.js';

const setup = () => {
  const files = new Map([
    ['/index.html', 'Market'],
    ['/pool/index.html', 'Pool'],
    ['/pool/index.txt', 'Pool RSC'],
    ['/404.html', 'Missing'],
    [scriptPath, 'JavaScript'],
  ]);
  const fetched = [];
  const env = {
    ACCESS_TEAM_DOMAIN: issuer,
    ACCESS_AUD: audience,
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        assert.equal(request.headers.has('authorization'), false);
        assert.equal(request.headers.has('cf-access-jwt-assertion'), false);
        assert.equal(request.headers.has('cookie'), false);
        fetched.push(path);
        if (!files.has(path)) return new Response(null, { status: 404 });
        return new Response(files.get(path), {
          headers: {
            'cache-control': 'public, max-age=3600',
            'cdn-cache-control': 'public, max-age=3600',
            'cloudflare-cdn-cache-control': 'public, max-age=3600',
          },
        });
      },
    },
  };
  const fetch = (path, assertion, method = 'GET') =>
    worker.fetch(
      new Request(`https://preview.example${path}`, {
        method,
        headers: {
          authorization: 'Basic retired-preview-credential',
          cookie: 'CF_Authorization=access-cookie',
          ...(assertion ? { 'cf-access-jwt-assertion': assertion } : {}),
        },
      }),
      env,
    );
  return { env, fetch, fetched };
};

const assertPrivate = (response) => {
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('cdn-cache-control'), null);
  assert.equal(response.headers.get('cloudflare-cdn-cache-control'), null);
};

test('denies requests without an Access assertion before inspecting HTML, scripts, or methods', async () => {
  const { fetch, fetched } = setup();
  for (const [path, method] of [
    ['/', 'GET'],
    [deepPath, 'GET'],
    [scriptPath, 'GET'],
    [scriptPath, 'HEAD'],
    ['/', 'POST'],
  ]) {
    const response = await fetch(path, undefined, method);
    assert.equal(response.status, 403);
    assertPrivate(response);
    assert.equal(await response.text(), '');
  }
  assert.deepEqual(fetched, []);
  assert.equal(keyEndpoint.mock.calls.length, 0);
});

test('rejects malformed, expired and mismatched assertions and fails closed without configuration', async () => {
  const { env, fetch, fetched } = setup();
  for (const header of [
    'invalid',
    await sign({ expires: 1 }),
    await sign({ aud: 'another-access-application' }),
    await sign({ iss: 'https://other.cloudflareaccess.com' }),
    await sign({ signer: otherKey.privateKey }),
  ]) {
    assert.equal((await fetch('/', header)).status, 403);
  }
  env.ACCESS_TEAM_DOMAIN = 'https://reviewers.cloudflareaccess.com.example.org';
  assert.equal((await fetch('/', valid)).status, 403);
  env.ACCESS_TEAM_DOMAIN = issuer;
  delete env.ACCESS_AUD;
  assert.equal((await fetch('/', valid)).status, 403);
  env.ACCESS_TEAM_DOMAIN = 'https://unavailable.cloudflareaccess.com';
  env.ACCESS_AUD = audience;
  keyEndpoint.mockResolvedValueOnce(new Response(null, { status: 503 }));
  assert.equal((await fetch('/', valid)).status, 403);
  assert.deepEqual(fetched, []);
});

test('serves authorized shells, RSC, and scripts with private response headers', async () => {
  const { fetch, fetched } = setup();
  for (const [path, body, page] of [
    ['/', 'Market', '/'],
    [deepPath, 'Pool', '/pool/'],
    ['/pool', 'Pool', '/pool/'],
    [`${deepPath}/index.txt`, 'Pool RSC', undefined],
    [scriptPath, 'JavaScript', undefined],
  ]) {
    const response = await fetch(path, valid);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(
      response.headers.get('content-security-policy'),
      manifest.pages[page]?.['content-security-policy'] ?? null,
    );
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
    assertPrivate(response);
  }
  const head = await fetch(scriptPath, valid, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assertPrivate(head);
  assert.deepEqual(fetched, [
    '/index.html',
    '/pool/index.html',
    '/pool/index.html',
    '/pool/index.txt',
    scriptPath,
    scriptPath,
  ]);
});

test('applies private response headers to authorized errors', async () => {
  const { env, fetch, fetched } = setup();
  const missing = await fetch('/missing', valid);
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), 'Missing');
  assert.equal(missing.headers.get('content-security-policy'), "default-src 'none'");
  assertPrivate(missing);
  const post = await fetch('/', valid, 'POST');
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  assertPrivate(post);
  assert.deepEqual(fetched, ['/missing', '/404.html']);
  delete env.ASSETS;
  const unavailable = await fetch('/', valid);
  assert.equal(unavailable.status, 502);
  assertPrivate(unavailable);
});
