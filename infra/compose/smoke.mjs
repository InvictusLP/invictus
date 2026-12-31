// From the repo root. Pass --build on the first run to build each image in isolation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { get } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const project = `invictus-rust-${randomUUID()}`;
const compose = [
  'compose',
  '-p',
  project,
  '--profile',
  '*',
  ...['compose-base', 'local', 'rust'].flatMap((file) => ['-f', `infra/compose/${file}.yaml`]),
];
const workers = ['worker-dispatch', 'worker-queue', 'worker-history'];
const apps = ['api', ...workers, 'console', 'telegram', 'web'];
const services = ['postgres', 'cache', 'queue', ...apps];
// What the seed service writes: each chain and the coin its gas is paid in.
const coins = {
  ethereum: 'ETH',
  bsc: 'BNB',
  base: 'ETH',
  robinhood: 'ETH',
  arc: 'USDC',
  hyperevm: 'HYPE',
  solana: 'SOL',
};

function docker(args, { input, expected = 0, stream = false } = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input,
    stdio: stream ? 'inherit' : 'pipe',
    env: { ...process.env, COMPOSE_DISABLE_ENV_FILE: '1', COMPOSE_PARALLEL_LIMIT: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== expected) {
    if (!stream) console.error(result.stderr);
    throw new Error(`docker ${args.join(' ')} exited ${result.status}`);
  }
  return stream ? '' : (expected ? result.stderr + result.stdout : result.stdout).trim();
}
const run = (args, options) => docker([...compose, ...args], options);

const live = JSON.parse(run(['-f', 'infra/compose/robinhood.yaml', 'config', '--format', 'json'])).services;
const writers = Object.keys(live).filter((name) =>
  live[name].environment?.WORKER_ROLES?.split(',').includes('token-metadata'),
);
assert.deepEqual(writers, ['worker-history']);
assert.equal(live.indexer.environment.INDEXER_CHAINS, 'eip155:4663');
assert.match(live.indexer.environment.RPC_ROBINHOOD_PRIMARY, /^https:\/\//);
assert.equal(live['worker-history'].environment.RPC_ROBINHOOD_PRIMARY, live.indexer.environment.RPC_ROBINHOOD_PRIMARY);

function upgrade(origin, from) {
  return new Promise((resolve, reject) => {
    const headers = {
      origin: from,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-key': randomBytes(16).toString('base64'),
      'sec-websocket-version': '13',
    };
    get(`${origin}/v1/live`, { headers, signal: AbortSignal.timeout(5000) })
      .on('response', (res) => {
        res.resume();
        resolve(res.statusCode);
      })
      .on('upgrade', (res, socket) => {
        socket.destroy();
        resolve(res.statusCode);
      })
      .on('error', reject);
  });
}

async function readWeb() {
  const origin = `http://${run(['port', 'web', '3000'])}`;
  const read = (path) => fetch(origin + path, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  for (const path of ['/pool/robinhood/uniswap/v3/main/0xabc', '/token/robinhood/0xabc']) {
    const res = await read(path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    await res.body.cancel();
  }
  for (const [path, status, code] of [
    ['/v1/network', 200],
    ['/v1/announcements', 200],
    ['/v1/pools?chain=robinhood', 200],
    ['/v1/me/positions', 401, 'unauthenticated'],
    ['/v1/no-such-path', 404, 'not_found'],
  ]) {
    const res = await read(path);
    assert.equal(res.status, status);
    assert.match(res.headers.get('content-type'), code ? /^application\/problem\+json/ : /^application\/json/);
    const body = await res.json();
    if (code) assert.equal(body.code, code);
    if (path.startsWith('/v1/pools')) assert.deepEqual(body.items, []);
  }
  assert.equal(await upgrade(origin, 'https://elsewhere.invalid'), 403);
  assert.equal(await upgrade(origin, origin), 101);
  console.log('web: static shells, empty directory, API problems and live origin checks passed');
}

async function readApi() {
  const address = run(['port', 'api', '8080']);
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const read = async (path, status) => {
    const options = { host: '127.0.0.1', port: address.split(':')[1], path, signal: AbortSignal.timeout(5000) };
    const response = await new Promise((resolve, reject) => get(options, resolve).on('error', reject));
    assert.equal(response.statusCode, status);
    let body = '';
    for await (const chunk of response.setEncoding('utf8')) {
      body += chunk;
      assert.ok(body.length <= 65536);
    }
    return JSON.parse(body);
  };
  const { chains } = await read('/v1/network', 200);
  assert.deepEqual(Object.fromEntries(chains.map((chain) => [chain.chain, chain.native.symbol])), coins);
  // Nothing has been measured yet, and the answer says so instead of showing a zero.
  for (const measurement of chains.flatMap((chain) => [chain.native.priceUsd, chain.gasUsd])) {
    assert.equal(measurement.status, 'unavailable');
    assert.ok(measurement.reason);
    assert.ok(!('value' in measurement));
  }
  for (const chain of Object.keys(coins)) {
    const { tokens } = await read(`/v1/tokens?chain=${chain}`, 200);
    assert.ok(
      tokens.some((token) => token.tier === 'native' && token.symbol === coins[chain]),
      `${chain} lists its gas coin`,
    );
    assert.ok(
      tokens.some((token) => token.tier === 'stable'),
      `${chain} lists a stablecoin`,
    );
  }
  const account = await read('/v1/me/profile', 401);
  assert.equal(account.code, 'unauthenticated');
  console.log('GET /v1/network and /v1/tokens 200 on seven chains, GET /v1/me/profile 401 unauthenticated');
}

if (process.argv.includes('--build')) {
  for (const service of ['certify', 'api', 'worker-queue', 'console', 'indexer', 'telegram', 'web']) {
    run(['build', service], { stream: true });
  }
}
const images = [...new Set(run(['config', '--images']).split(/\r?\n/))];
for (const image of images.filter((name) => name.startsWith('invictus-rust-') && name.endsWith(':local'))) {
  console.log(image, docker(['image', 'inspect', '--format', '{{.Size}}', image]), 'bytes');
}
function assertClean() {
  for (const resource of ['container', 'volume', 'network']) {
    const args = [resource, 'ls', '-q', '--filter', `label=com.docker.compose.project=${project}`];
    if (resource === 'container') args.push('-a');
    assert.equal(docker(args), '');
  }
}
assertClean();
console.log('Temporary project', project);
try {
  run(['up', '-d', '--no-build', '--wait', '--wait-timeout', '180', ...apps], { stream: true });
  const ids = Object.fromEntries(services.map((name) => [name, run(['ps', '-q', name])]));
  for (const id of Object.values(ids)) assert.match(id, /^[a-f0-9]{12,64}$/);
  const sql = (input) =>
    run(['exec', '-T', 'postgres', 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'invictus'], {
      input,
    });
  assert.equal(sql("SELECT EXISTS(SELECT FROM worker_job.jobs WHERE state='done')"), 't');
  assert.equal(
    sql(`SELECT count(DISTINCT usename) = 5 AND bool_and(ssl)
      FROM pg_stat_activity JOIN pg_stat_ssl USING (pid)
      WHERE usename IN ('readonly','api','local_queue','local_dispatch','local_history')`),
    't',
  );
  await readApi();
  await readWeb();
  const refusal = run(['run', '--no-deps', '--rm', '-T', 'indexer'], { expected: 1 });
  assert.match(refusal, /indexer stopped: missing RPC endpoint/);
  console.log('indexer stopped: missing RPC endpoint (expected exit 1)');
  // With its own login and a provider that never answers, it stays ready and waits instead of halting.
  const waiting = run([
    ...['run', '-d', '--no-deps', '-T', '-e', 'RPC_SOLANA_PRIMARY=https://rpc.invalid'],
    ...['-e', 'INDEXER_CHAINS=solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'indexer'],
  ]);
  assert.match(waiting, /^[a-f0-9]{12,64}$/);
  try {
    await sleep(5000);
    docker(['exec', waiting, 'probe', '8081', '/readyz']);
  } catch (error) {
    console.error(docker(['logs', '--tail', '30', waiting]));
    throw error;
  } finally {
    docker(['rm', '-f', waiting]);
  }
  console.log('indexer ready on its own login while its provider is unreachable');
  console.log(docker(['stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}}', ...Object.values(ids)]));

  const probeOf = (name) => (name === 'api' ? ['invictus-api', 'check'] : ['probe', '8081', '/readyz']);
  const checked = ['api', 'console', ...workers];
  docker(['stop', ids.postgres]);
  // The worker exits on a failed query and restarts. The API and Console keep serving probes.
  for (const name of checked) {
    const inspect = () => docker(['inspect', '--format', '{{.State.Status}}', ids[name]]);
    const stopped = (status) => ['exited', 'restarting'].includes(status);
    const status = inspect();
    if (workers.includes(name) && stopped(status)) {
      console.log(name, status);
      continue;
    }
    assert.equal(status, 'running');
    try {
      docker(['exec', ids[name], ...probeOf(name)], { expected: 1 });
    } catch (error) {
      if (!workers.includes(name)) throw error;
      const current = inspect();
      if (!stopped(current)) throw error;
      console.log(name, current);
      continue;
    }
    console.log(name, 'not ready');
  }
  docker(['start', ids.postgres]);
  // Docker keeps an old healthy result through a short outage, so ask each service itself.
  const probe = (name) => spawnSync('docker', ['exec', ids[name], ...probeOf(name)], { stdio: 'ignore' }).status === 0;
  const healthy = () =>
    docker(['inspect', '--format', '{{.State.Health.Status}}', ...Object.values(ids)])
      .split(/\r?\n/)
      .every((value) => value === 'healthy');
  for (let attempt = 0; !(healthy() && checked.every(probe)); attempt++) {
    if (attempt === 60) throw new Error(`Not recovered: ${checked.filter((name) => !probe(name)).join(', ')}`);
    await sleep(2000);
  }
  await readApi();
  console.log('Rust stack recovered');
} catch (error) {
  // Never dump the full database log or the container environment.
  const logs = run(['logs', '--no-color', '--tail', '30', 'certify', 'logins', 'seed', ...apps]);
  for (const line of logs.split(/\r?\n/)) {
    if (/invictus-(api|worker|console):|Error:|error:|failed|denied|unavailable|invalid|cannot|not found/i.test(line))
      console.error(line.replace(/[0-9a-f]{64}/gi, '[redacted]'));
  }
  throw error;
} finally {
  run(['down', '-v', '--timeout', '15'], { stream: true });
  assertClean();
}
