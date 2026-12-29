// Run from apps/web after a production export. Only localhost is reachable from this browser.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Next 16 writes a length-prefixed JSON header followed by binary graph edges.
// Rank sources in the route's client bootstrap and render groups. Never attribute server or async-only code.
function largestModules(route) {
  const segment = route === '/404/' || route === '/404.html' ? '_not-found' : route;
  const file = readFileSync(join('.next/diagnostics/analyze/data', segment, 'analyze.data'));
  const graph = JSON.parse(file.toString('utf8', 4, 4 + file.readUInt32BE()));
  if (graph.schema_version !== 1) throw Error('Unknown Next analyzer format');
  const initial = new Set(
    graph.chunk_groups.filter((group) => group.kind !== 'async').flatMap((group) => group.output_file_indices),
  );
  const totals = new Map();
  for (const part of graph.chunk_parts) {
    if (!initial.has(part.output_file_index)) continue;
    const output = graph.output_files[part.output_file_index].filename;
    if (!output.startsWith('[client-fs]/_next/static/chunks/') || !output.endsWith('.js')) continue;
    let name = '';
    for (let i = part.source_index; i !== null; i = graph.sources[i].parent_source_index)
      name = graph.sources[i].path + name;
    name = name.split('node_modules/').at(-1).split('apps/web/').at(-1).split(' [app-')[0];
    totals.set(name, (totals.get(name) ?? 0) + part.size);
  }
  return [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
}

const host = '127.0.0.1';
const origin = 'http://127.0.0.1:4175';
const preview = spawn(
  process.execPath,
  ['scripts/preview.mjs', ...(process.argv.includes('--brotli4') ? ['--brotli4'] : [])],
  { env: { ...process.env, PORT: '4176' } },
);
const mock = spawn(process.execPath, ['--import', './mocks/alias.ts', 'mocks/server.ts'], {
  env: { ...process.env, MOCK_PORT: '4177', MOCK_ALLOWED_ORIGIN: origin, MOCK_FROZEN: 'true' },
});
const server = createServer((req, res) => {
  const upstream = request(
    { host, port: req.url.startsWith('/v1/') ? 4177 : 4176, path: req.url, method: req.method, headers: req.headers },
    (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on('error', () => res.destroy());
  req.pipe(upstream);
});
server.on('upgrade', (req, socket, head) => {
  const upstream = connect(4177, host, () => {
    upstream.write(
      'GET ' +
        req.url +
        ' HTTP/1.1\r\n' +
        Object.entries(req.headers)
          .map(([key, value]) => `${key}: ${value}`)
          .join('\r\n') +
        '\r\n\r\n',
    );
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
  socket.on('close', () => upstream.destroy());
});
// The earlier revision predates the visibility and focus behaviour asserted after measurement.
const baseline = process.argv.includes('--baseline');
let browser;
try {
  await Promise.all(
    [preview, mock].map((child) => {
      child.stderr.pipe(process.stderr);
      return Promise.race([
        once(child.stdout, 'data'),
        once(child, 'exit').then(() => {
          throw Error('Server exited early');
        }),
      ]);
    }),
  );
  server.listen(4175, host);
  await once(server, 'listening');
  browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  const manifest = JSON.parse(readFileSync('out/_shells.json', 'utf8'));
  let pool;
  let checked = false;
  for (const route of [
    '/',
    ...Object.keys(manifest.pages)
      .filter((p) => p !== '/')
      .sort(),
    '/',
    '/',
  ]) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      serviceWorkers: 'block',
    });
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 80,
      downloadThroughput: 1000000,
      uploadThroughput: 250000,
    });
    await page.addInitScript(() => {
      window.metrics = { lcp: 0, cls: 0, event: 0, delay: 0, shifts: [] };
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.metrics.lcp = Math.round(e.startTime);
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries())
          if (!e.hadRecentInput) {
            window.metrics.cls += e.value;
            window.metrics.shifts.push([e.value, e.sources.map((s) => s.node?.nodeName)]);
          }
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries())
          if (e.interactionId) {
            window.metrics.event = Math.max(window.metrics.event, e.duration);
            window.metrics.delay = Math.max(window.metrics.delay, Math.round(e.processingStart - e.startTime));
          }
      }).observe({ type: 'event', durationThreshold: 16, buffered: true });
    });
    const sockets = [];
    page.on('websocket', (socket) => {
      if (new URL(socket.url()).pathname === '/v1/live') sockets.push(socket);
    });
    const requests = [];
    const errors = [];
    page.on('request', (req) => requests.push(new URL(req.url()).pathname));
    page.on('pageerror', (e) => errors.push(e.name));
    await page.goto(origin + (route === '/pool/' ? pool : route), { waitUntil: 'load', timeout: 90000 });
    if (route === '/') {
      const link = page.locator('a[href^="/pool/"]').first();
      await link.waitFor({ state: 'attached', timeout: 15000 });
      pool = await link.getAttribute('href', { timeout: 2000 });
    }
    await page.waitForLoadState('networkidle', { timeout: 15000 });
    await page.waitForTimeout(1000);
    const resources = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((r) => [new URL(r.name).pathname, r.encodedBodySize]),
    );
    const sum = (ext) => resources.reduce((total, [path, size]) => total + (path.endsWith(ext) ? size : 0), 0);
    const record = {
      route,
      js: sum('.js'),
      css: sum('.css'),
      requests: requests.length,
      resources,
      modules: sum('.js') ? largestModules(route) : [],
    };
    if (route === '/') {
      if (!baseline) {
        if (await page.getByRole('dialog').count()) throw Error('Release notes interrupted a first visit');
        if (requests.filter((path) => path === '/v1/pools').length !== 1) throw Error('Expected a single pool request');
        if (
          !(await page.evaluate(() =>
            performance
              .getEntriesByType('resource')
              .some((r) => new URL(r.name).pathname === '/v1/pools' && r.initiatorType === 'link'),
          ))
        )
          throw Error('Pool request did not start from HTML');
      }
      if (await page.getByRole('dialog').count()) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        await page.evaluate(() => {
          window.metrics.delay = 0;
          window.metrics.event = 0;
        });
      }
      await page.getByRole('button', { name: 'Search', exact: true }).first().tap({ timeout: 6000 });
      await page.waitForTimeout(1300);
      Object.assign(record, await page.evaluate(() => window.metrics));
    }
    if (errors.length) throw Error(`${route} browser errors ${errors.join(', ')}`);
    console.log(JSON.stringify(record));
    if (!baseline && route === '/' && !checked) {
      // Check the demand-loaded controls only after recording the first interaction.
      await page.getByRole('dialog').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      for (const label of ['Terminal menu', 'Filters', 'Create pool']) {
        const button = page.getByRole('button', { name: label, exact: true });
        await button.focus();
        await button.press('Enter');
        await page.waitForFunction(() => document.querySelector('[role="dialog"]')?.contains(document.activeElement));
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
      }
      if (errors.length) throw Error(`Opening dialogs raised ${errors.join(', ')}`);
      // A previous release in the same browser should still trigger the dialog once.
      await page.evaluate(() => {
        const key = 'invictus:announcements';
        const seen = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (!seen?.version) throw Error('First release was not recorded');
        localStorage.setItem(key, JSON.stringify({ ...seen, version: 'previous' }));
      });
      await page.reload();
      await page.getByRole('dialog', { name: "What's new" }).waitFor();
      if (!(await page.locator('a[href^="/pool/"]').count())) throw Error('Release dialog preceded the list');
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      checked = true;
    }
    if (!baseline && route === '/pool/') {
      if (sockets.length !== 1) throw Error('Expected one pool stream');
      const socket = sockets[0];
      for (const hidden of [true, false]) {
        const message = socket.waitForEvent('framesent', {
          predicate: (frame) => JSON.parse(frame.payload).type === (hidden ? 'unsubscribe' : 'subscribe'),
          timeout: 5000,
        });
        await page.evaluate((value) => {
          Object.defineProperty(document, 'hidden', { configurable: true, value });
          document.dispatchEvent(new Event('visibilitychange'));
        }, hidden);
        await message;
      }
    }
    await page.context().close();
  }
} finally {
  await browser?.close();
  server.close();
  server.closeAllConnections();
  preview.kill();
  mock.kill();
}
