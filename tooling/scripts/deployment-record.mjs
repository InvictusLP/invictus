import { readFileSync } from 'node:fs';

const services = {
  postgres: null,
  queue: null,
  cache: null,
  collector: null,
  api: 'api',
  'worker-queue': 'worker',
  'worker-loops': 'worker',
  'worker-history': 'worker',
  indexer: 'indexer',
  web: 'web',
};

function composeRows(text) {
  const input = text.trim();
  if (!input) return [];
  if (input.startsWith('[')) return JSON.parse(input);
  return input.split('\n').map((line) => JSON.parse(line));
}

function describeService(name, app, rows) {
  if (rows.length === 0) return [name, 'missing', '—'];
  const image = rows[0].Image;
  const imagePrefix = `ghcr.io/invictuslp/invictus-${app}@`;
  const digest =
    app && typeof image === 'string' && image.startsWith(imagePrefix) ? image.slice(imagePrefix.length) : '';
  const pinned = /^sha256:[a-f0-9]{64}$/.test(digest);
  if (app && (!pinned || rows.some((row) => row.Image !== image))) {
    return [name, 'image digest mismatch or unavailable', '—'];
  }
  const ready = rows.every(
    ({ State, Health }) => State === 'running' && (Health === 'healthy' || (name === 'collector' && Health === '')),
  );
  const status = name === 'collector' ? 'running' : 'ready';
  return [name, ready ? status : 'not ready', pinned ? `\`${digest}\`` : '—'];
}

const [environment, commit, ci, smoke = 'pending', ...extra] = process.argv.slice(2);
if (
  !['staging', 'production'].includes(environment) ||
  !/^[a-f0-9]{40}$/.test(commit) ||
  !/^https:\/\/github\.com\/InvictusLP\/(?:app|invictus)\/actions\/runs\/[0-9]+$/i.test(ci) ||
  !['pending', 'passed', 'failed'].includes(smoke) ||
  extra.length > 0
) {
  console.error('Usage: deployment-record.mjs <staging|production> <commit-sha> <CI-run-URL> [pending|passed|failed]');
  process.exit(2);
}

try {
  const rows = composeRows(readFileSync(0, 'utf8'));
  const observed = Object.entries(services);
  if (rows.some(({ Service }) => Service === 'telegram')) observed.push(['telegram', 'telegram']);
  const evidence = observed.map(([service, app]) =>
    describeService(
      service,
      service === 'web' && environment === 'staging' ? 'web-staging' : app,
      rows.filter(({ Service }) => Service === service),
    ),
  );
  const workerDigests = new Set(evidence.filter(([name]) => name.startsWith('worker-')).map((row) => row[2]));
  for (const row of evidence) {
    if (workerDigests.size > 1 && row[0].startsWith('worker-') && row[1] === 'ready') {
      row[1] = 'worker image digest mismatch';
    }
  }
  console.log(`# Deployment record for ${environment}

- Release candidate commit \`${commit}\`
- [Candidate CI run](${ci})
- Observed at \`${new Date().toISOString()}\`
- End-to-end smoke test **${smoke}** (operator result)

| Service | Status | Observed application image digest |
| --- | --- | --- |
${evidence.map((row) => `| ${row.join(' | ')} |`).join('\n')}`);
  if (smoke !== 'passed' || evidence.some(([, status]) => !['ready', 'running'].includes(status))) process.exitCode = 1;
} catch {
  console.error('Could not read Docker Compose status. Supply the output of docker compose ps --all --format json.');
  process.exitCode = 2;
}
