import assert from 'node:assert/strict';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { afterAll, beforeAll, test } from 'vitest';
import { previewWorker } from './worker.mjs';

// Node has the same constant-time primitive outside its SubtleCrypto implementation.
beforeAll(() => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { value: timingSafeEqual, configurable: true });
});
afterAll(() => {
  delete crypto.subtle.timingSafeEqual;
});

const manifest = {
  shells: [{ prefix: '/pool/', shell: '/pool/' }],
  pages: {
    '/': { 'content-security-policy': "script-src 'self'" },
    '/pool/': { 'content-security-policy': "script-src 'self' 'sha256-test'" },
    '/404.html': { 'content-security-policy': "default-src 'none'" },
  },
};
const worker = previewWorker(manifest);

const token = randomBytes(32).toString('base64url');
const digest = createHash('sha256').update(token).digest('hex');
const auth = (value) => `Basic ${Buffer.from(value).toString('base64')}`;
const valid = auth(`preview:${token}`);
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
    PREVIEW_TOKEN_SHA256: digest,
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        assert.equal(request.headers.has('authorization'), false);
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
  const fetch = (path, authorization, method = 'GET') =>
    worker.fetch(
      new Request(`https://preview.example${path}`, { method, headers: authorization ? { authorization } : {} }),
      env,
    );
  return { env, fetch, fetched };
};

const assertPrivate = (response) => {
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('cdn-cache-control'), null);
  assert.equal(response.headers.get('cloudflare-cdn-cache-control'), null);
};

test('challenges signed-out requests before inspecting HTML, scripts, or methods', async () => {
  const { fetch, fetched } = setup();
  for (const [path, method] of [
    ['/', 'GET'],
    [deepPath, 'GET'],
    [scriptPath, 'GET'],
    [scriptPath, 'HEAD'],
    ['/', 'POST'],
  ]) {
    const response = await fetch(path, undefined, method);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate'), /^Basic /);
    assertPrivate(response);
    assert.equal(await response.text(), '');
  }
  assert.deepEqual(fetched, []);
});

test('rejects malformed credentials, incorrect tokens, and invalid configuration', async () => {
  const { env, fetch, fetched } = setup();
  for (const header of [
    'Bearer anything',
    'Basic ???',
    `${valid}, ${valid}`,
    auth(`other:${token}`),
    auth('preview:short'),
    auth(`preview:${randomBytes(32).toString('base64url')}`),
  ]) {
    assert.equal((await fetch('/', header)).status, 401);
  }
  for (const value of [undefined, '', '0'.repeat(63), 'x'.repeat(64)]) {
    env.PREVIEW_TOKEN_SHA256 = value;
    assert.equal((await fetch('/', valid)).status, 401);
  }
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
