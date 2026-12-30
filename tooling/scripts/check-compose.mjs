// Fails when the resolved Compose files break a rule a render alone does not catch: a service on a store network it
// does not use (or off one it does), a Node app without an init or (but the web) without a /readyz healthcheck, a
// worker role in no group or in two or a service running other roles than its group, a production service without
// its cpu and pid limits, a staging limit above production's, or a store network that is not internal in production.
import { spawnSync } from 'node:child_process';
import { JOBS } from '../../packages/schemas/src/internal/jobs.ts';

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
    env: { ...process.env, COMPOSE_DISABLE_ENV_FILE: '1', ...placeholders },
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
  'worker-queue': ['db', 'queue', 'default'],
  'worker-loops': ['db', 'queue', 'cache', 'default'],
  'worker-history': ['db', 'queue', 'cache', 'default'],
  indexer: ['db', 'cache', 'default'],
  // The web and the collector reach no store; each keeps the default network, which production leaves open to the
  // outside (the collector sends to Grafana). API and indexer also use this existing egress path.
  // The Telegram bot reaches the api over the default network and keeps no store.
  telegram: ['default'],
  web: ['default'],
  collector: ['default'],
};
const nodeApps = ['api', 'worker-queue', 'worker-loops', 'worker-history', 'indexer', 'telegram', 'web'];
// The apps that serve `/readyz` on the private port 8081 and are healthy only when it answers.
const probed = nodeApps.filter((name) => name !== 'web' && name !== 'telegram');

// Every job kind is in exactly one group of the worker, and each group is a service with its own roles. `pending` are
// the kinds without a handler in apps/worker/src/main.ts yet, which a process refuses to start with: they are in
// their group but in no service until their handler lands (the signer's group has no service until then).
const groups = {
  'worker-queue': [
    'outbox-dispatch',
    'fx',
    'sanctions',
    'idempotency-purge',
    'position-valuation',
    'alert-range',
    'alert-account',
    'alert-digest',
    'enrich',
  ],
  'worker-loops': [
    'refresh',
    'anti-entropy',
    'provider-refresh',
    'token-metadata',
    'pool-fee',
    'attention-trim',
    'discover',
    'warm-up',
  ],
  'worker-history': ['pool-history', 'candle-repair', 'wallet-backfill'],
  signer: ['operation-status'],
};
const pending = ['wallet-backfill', 'operation-status'];

// Service::new in apps/worker/rust/src/intake/service.rs admits only a subset of the roles.
// No RPC or external provider is configured in the local Rust project.
const offline = {
  'no cache loop in the worker binary': [
    'refresh',
    'anti-entropy',
    'provider-refresh',
    'attention-trim',
    'discover',
    'warm-up',
  ],
  'requires an RPC': ['token-metadata', 'pool-fee', 'pool-history', 'wallet-backfill'],
  'requires a live provider': ['enrich', 'fx', 'sanctions'],
  'requires a separate signer': ['operation-status'],
};
const rustGroups = {
  ...groups,
  'worker-queue': groups['worker-queue'].filter((role) => role !== 'outbox-dispatch'),
  'worker-dispatch': ['outbox-dispatch'],
  // `token-prices` is a loop of the Rust worker alone, so it is no job kind.
  'worker-history': [...groups['worker-history'], 'token-prices'],
};
const rustStores = {
  ...stores,
  'worker-dispatch': stores['worker-queue'],
  console: ['db'],
  logins: ['db'],
  seed: ['db'],
  certify: [],
};

const problems = [];
const fail = (message) => problems.push(message);
const own = (config, name) => Object.keys(config.services[name].networks ?? { default: null }).sort();

const configs = {
  local: resolve('compose-base', 'local'),
  rust: resolve('compose-base', 'local', 'rust'),
  production: resolve('compose-base', 'production'),
  staging: resolve('compose-base', 'production', 'staging'),
};
for (const [environment, config] of Object.entries(configs)) {
  for (const [name, service] of Object.entries(config.services)) {
    const rust = environment === 'rust';
    const expected = (rust ? rustStores : stores)[name];
    if (!expected) {
      fail(`${environment}: service ${name} is not in tooling/scripts/check-compose.mjs; say which stores it uses`);
      continue;
    }
    const actual = service.network_mode === 'none' ? [] : own(config, name);
    if (actual.join() !== [...expected].sort().join())
      fail(`${environment}: ${name} is on [${actual}] but uses [${expected}]`);
    if (nodeApps.includes(name) && service.init !== true) fail(`${environment}: ${name} runs without an init`);
    if (!rust && probed.includes(name) && !service.healthcheck?.test?.includes('http://127.0.0.1:8081/readyz'))
      fail(`${environment}: ${name} has no healthcheck on /readyz`);
    if (rust) {
      if (
        !service.read_only ||
        !service.cap_drop?.includes('ALL') ||
        service.cap_add?.length ||
        !service.security_opt?.includes('no-new-privileges:true') ||
        service.privileged
      )
        fail(`rust: ${name} lost its hardening`);
      if (name === 'certify' && service.network_mode !== 'none')
        fail('rust: certificate generation has network access');
      if (service.ports?.some((p) => p.host_ip !== '127.0.0.1' || !['api', 'web'].includes(name) || p.target === 8081))
        fail(`rust: unexpected published port for ${name}`);
      if (['api', 'telegram', 'indexer', 'console'].includes(name) || name.startsWith('worker-')) {
        const app = name.split('-')[0];
        const file = app === 'indexer' ? 'infra/compose/indexer.Dockerfile' : `apps/${app}/rust/Dockerfile`;
        if (!service.init || service.build?.dockerfile !== file || service.image !== `invictus-rust-${app}:local`)
          fail(`rust: ${name} must run its Rust image with init`);
        const probe =
          { api: 'CMD invictus-api check', telegram: 'CMD bash /probe.sh 8082 /livez' }[app] ??
          'CMD probe 8081 /readyz';
        if (service.healthcheck?.disable || service.healthcheck?.test?.join(' ') !== probe)
          fail(`rust: wrong health command for ${name}`);
        const login = `${name.replace('worker-', '')}-login`;
        const volumes = service.volumes?.filter((mount) => mount.type === 'volume') ?? [];
        if (volumes.length !== 1 || volumes[0].source !== login || volumes[0].target !== '/db' || !volumes[0].read_only)
          fail(`rust: ${name} must mount only its own login volume, read-only`);
        if (
          service.environment?.DATABASE_URL ||
          service.environment?.SERVICE_TOKEN ||
          service.environment?.TELEGRAM_WEBHOOK_SECRET ||
          (app !== 'telegram' && service.depends_on?.logins?.condition !== 'service_completed_successfully')
        )
          fail(`rust: ${name} must wait for its own login and never inherit the superuser URL`);
        if (
          !['telegram', 'console'].includes(app) &&
          service.depends_on?.seed?.condition !== 'service_completed_successfully'
        )
          fail(`rust: ${name} must wait for the seeded chains`);
      }
    }
  }
}
for (const name of Object.keys(rustStores)) {
  if (name !== 'worker-loops' && !configs.rust.services[name]) fail(`rust: missing ${name}`);
}
if (
  configs.rust.services.postgres.environment.POSTGRES_HOST_AUTH_METHOD !== 'scram-sha-256' ||
  !configs.rust.services.postgres.command.includes('ssl=on') ||
  !configs.rust.services.postgres.command.includes('hba_file=/etc/pg_hba.conf') ||
  configs.rust.services.postgres.depends_on?.certify?.condition !== 'service_completed_successfully' ||
  configs.rust.services.logins.depends_on?.postgres?.condition !== 'service_healthy'
)
  fail('rust: Postgres needs TLS and password authentication');

const grouped = Object.values(groups).flat();
for (const role of Object.keys(JOBS)) {
  const count = grouped.filter((name) => name === role).length;
  if (count !== 1) fail(`worker role ${role} is in ${count} groups, not one`);
}
for (const role of grouped) if (!(role in JOBS)) fail(`worker group names ${role}, which is no job kind`);
for (const [environment, config] of Object.entries(configs)) {
  const omitted = environment === 'rust' ? Object.values(offline).flat() : pending;
  for (const [group, roles] of Object.entries(environment === 'rust' ? rustGroups : groups)) {
    const deployed = roles.filter((role) => !omitted.includes(role));
    const service = config.services[group];
    if (deployed.length === 0) {
      if (service) fail(`${environment}: ${group} has no role with a handler, so no service`);
      continue;
    }
    const set = (service?.environment?.WORKER_ROLES ?? '').split(',').filter(Boolean).sort();
    if (set.join() !== [...deployed].sort().join())
      fail(`${environment}: ${group} runs [${set}], its group is [${deployed}]`);
  }
}

for (const environment of ['production', 'staging', 'rust']) {
  const { services, networks } = configs[environment];
  for (const [name, service] of Object.entries(services)) {
    for (const limit of ['mem_limit', 'cpus', 'pids_limit'])
      if (service[limit] === undefined) fail(`${environment}: ${name} has no ${limit}`);
  }
  if (environment === 'rust') continue;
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
