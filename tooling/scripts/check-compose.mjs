// Fails when the resolved Compose files break a rule a render alone does not catch: a service on a store network it
// does not use (or off one it does), a Node app without an init, a production service without its cpu and pid limits,
// a staging limit above production's, or a store network that is not internal in production.
import { spawnSync } from 'node:child_process';

const dir = 'infra/compose';
const digest = `sha256:${'0'.repeat(64)}`;
// What production requires in its .env; any value renders.
const placeholders = {
  API_TRUST_PROXY: '172.20.0.5',
  GRAFANA_OTLP_ENDPOINT: 'http://127.0.0.1:9',
  INVICTUS_ENV: 'staging',
  WEB_ORIGIN: 'https://app.example.com',
  API_PUBLIC_ORIGIN: 'https://api.example.com',
  INVICTUS_API_DIGEST: digest,
  INVICTUS_WORKER_DIGEST: digest,
  INVICTUS_INDEXER_DIGEST: digest,
  INVICTUS_WEB_DIGEST: digest,
};

function resolve(...files) {
  const args = [
    'compose',
    ...files.flatMap((file) => ['-f', `${dir}/${file}.yaml`]),
    '--profile',
    '*',
    'config',
    '--format',
    'json',
  ];
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...process.env, ...placeholders },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    console.error(result.stderr || `docker ${args.join(' ')} failed`);
    process.exit(2);
  }
  return JSON.parse(result.stdout);
}

// Required networks: store access follows each app's env.ts; api and indexer also need default egress.
// A service absent from this table fails the check.
const stores = {
  postgres: ['db'],
  queue: ['queue'],
  cache: ['cache'],
  api: ['db', 'cache', 'default'],
  worker: ['db', 'queue'],
  indexer: ['db', 'cache', 'default'],
  // The web and the collector reach no store; each keeps the default network, which production leaves open to the
  // outside (the collector sends to Grafana). API and indexer also use this existing egress path.
  web: ['default'],
  collector: ['default'],
};
const nodeApps = ['api', 'worker', 'indexer', 'web'];

const problems = [];
const fail = (message) => problems.push(message);
const own = (config, name) => Object.keys(config.services[name].networks ?? { default: null }).sort();

const configs = {
  local: resolve('base', 'local'),
  production: resolve('base', 'production'),
  staging: resolve('base', 'production', 'staging'),
};
for (const [environment, config] of Object.entries(configs)) {
  for (const [name, service] of Object.entries(config.services)) {
    const expected = stores[name];
    if (!expected) {
      fail(`${environment}: service ${name} is not in tooling/scripts/check-compose.mjs; say which stores it uses`);
      continue;
    }
    const actual = own(config, name);
    if (actual.join() !== [...expected].sort().join())
      fail(`${environment}: ${name} is on [${actual}] but uses [${expected}]`);
    if (nodeApps.includes(name) && service.init !== true) fail(`${environment}: ${name} runs without an init`);
  }
}

for (const environment of ['production', 'staging']) {
  const { services, networks } = configs[environment];
  for (const [name, service] of Object.entries(services)) {
    for (const limit of ['mem_limit', 'cpus', 'pids_limit'])
      if (service[limit] === undefined) fail(`${environment}: ${name} has no ${limit}`);
  }
  for (const store of ['db', 'queue', 'cache'])
    if (networks[store]?.internal !== true) fail(`${environment}: network ${store} is not internal`);
}
for (const [name, service] of Object.entries(configs.staging.services)) {
  const full = configs.production.services[name];
  for (const limit of ['mem_limit', 'cpus', 'pids_limit'])
    if (Number(service[limit]) > Number(full[limit])) fail(`staging: ${name} ${limit} is above production's`);
}

if (problems.length > 0) {
  console.error(`Compose rules broken:\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('Compose files keep their network, init and limit rules.');
