import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = new URL('./deployment-record.mjs', import.meta.url);
const digest = `sha256:${'a'.repeat(64)}`;
const composeRows = () =>
  [
    'postgres',
    'queue',
    'cache',
    'collector',
    'api',
    'worker-queue',
    'worker-loops',
    'worker-history',
    'indexer',
    'web',
  ].map((Service) => ({
    Service,
    State: 'running',
    Health: Service === 'collector' ? '' : 'healthy',
    Image: `ghcr.io/invictuslp/invictus-${Service === 'web' ? 'web-staging' : Service.split('-')[0]}@${digest}`,
    Command: 'do not disclose container arguments',
  }));

const run = (input, smoke) =>
  spawnSync(
    process.execPath,
    [script.pathname, 'staging', '1'.repeat(40), 'https://github.com/InvictusLP/app/actions/runs/123', ...smoke],
    { input, encoding: 'utf8' },
  );

test('records ready services and image digests from either Compose JSON format', () => {
  const rows = composeRows();
  for (const input of [JSON.stringify(rows), rows.map((row) => JSON.stringify(row)).join('\n')]) {
    const result = run(input, ['passed']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /worker-history \| ready/);
    assert.ok(result.stdout.includes(digest));
    assert.match(result.stdout, /smoke test \*\*passed\*\*/);
    assert.doesNotMatch(result.stdout, /do not disclose/);
  }
});

test('does not report readiness if a service or digest is missing, workers differ, or smoke is pending', () => {
  const rows = composeRows();
  const indexer = rows.find(({ Service }) => Service === 'indexer');
  indexer.Image = 'ghcr.io/invictuslp/invictus-indexer:main';
  rows.find(({ Service }) => Service === 'web').Image = `ghcr.io/invictuslp/invictus-web@${digest}`;
  rows.find(({ Service }) => Service === 'api').Health = 'unhealthy';
  rows.find(({ Service }) => Service === 'worker-history').Image =
    `ghcr.io/invictuslp/invictus-worker@sha256:${'b'.repeat(64)}`;
  const result = run(JSON.stringify(rows.filter(({ Service }) => Service !== 'cache')), ['passed']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /cache \| missing/);
  assert.match(result.stdout, /api \| not ready/);
  assert.match(result.stdout, /indexer \| image digest mismatch or unavailable/);
  assert.match(result.stdout, /web \| image digest mismatch or unavailable/);
  assert.match(result.stdout, /worker-history \| worker image digest mismatch/);
  assert.equal(run(JSON.stringify(composeRows()), []).status, 1);
  assert.equal(run('[]', ['passed']).status, 1);
  assert.equal(run('not JSON', ['passed']).status, 2);
});

test('starts staging with its limits before the optional RPC overlay', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'start-compose-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scripts = join(dir, 'tooling', 'scripts');
  mkdirSync(scripts, { recursive: true });
  copyFileSync(new URL('./production-up.sh', import.meta.url), join(scripts, 'production-up.sh'));
  writeFileSync(join(dir, 'docker'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const start = (environment) =>
    spawnSync('sh', [join(scripts, 'production-up.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        INVICTUS_COMPOSE_OVERLAY: 'rpc.yaml',
        INVICTUS_ENV: environment,
      },
    });

  writeFileSync(join(dir, '.env'), 'INVICTUS_ENV=staging\n');
  const staging = start('staging');
  assert.equal(staging.status, 0, staging.stderr);
  assert.match(staging.stdout, /production\.yaml\n-f\ninfra\/compose\/staging\.yaml\n-f\nrpc\.yaml/);
  assert.equal(start('production').status, 1);

  writeFileSync(join(dir, '.env'), 'INVICTUS_ENV=production\n');
  assert.equal(start('staging').status, 1);
  const production = start('production');
  assert.equal(production.status, 0, production.stderr);
  assert.doesNotMatch(production.stdout, /staging\.yaml/);
});
