// ADR-0151: requirements trace to ADRs and stories trace to requirements. Fails when an ADR that is not superseded is
// served by no requirement, when a requirement names an ADR that does not exist, or when a story names a requirement
// that does not exist. `--print` lists, for each ADR, the requirements it serves.
// ADR-0161: component specs and dependency interfaces trace to requirements and ADRs. Fails when a document's header is
// malformed or missing a field, names an id that does not exist or an ADR that is superseded or only proposed, when an
// app or package of ADR-0174 has no spec, when a functional requirement in scope has no component, when one still
// awaiting its decision is given one, or when docs/design/traceability.md differs; `--write` rewrites it.
// ADR-0172: an app or package that exists has an AGENTS.md, and a CLAUDE.md that only imports it.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const dir = 'docs/decisions';
const adrs = new Map();
for (const file of readdirSync(dir).filter((name) => /^ADR-\d{4}\.md$/.test(name))) {
  const text = readFileSync(`${dir}/${file}`, 'utf8');
  adrs.set(file.slice(0, 8), /^- Status: (.+)$/m.exec(text)?.[1] ?? '');
}

const served = new Map();
const ids = new Set();
const dropped = new Set();
const awaiting = new Set();
const problems = [];
for (const file of ['functional.md', 'nonfunctional.md']) {
  for (const line of readFileSync(`docs/requirements/${file}`, 'utf8').split('\n')) {
    const id = /^\| ((?:FR|NFR)-\d{3}) \|/.exec(line)?.[1];
    if (!id) continue;
    if (ids.has(id)) problems.push(`${id} is defined twice`);
    ids.add(id);
    if (line.split('|')[3].trim() === 'dropped') dropped.add(id);
    // Awaiting: the row says it needs an ADR, or every ADR it names is only Proposed.
    const named = line.split('|')[4].match(/ADR-\d{4}/g) ?? [];
    if (/needs an? [a-z ]*ADR/.test(line) || (named.length > 0 && named.every((adr) => adrs.get(adr) === 'Proposed'))) {
      awaiting.add(id);
    }
    for (const adr of line.match(/ADR-\d{4}/g) ?? []) {
      if (!adrs.has(adr)) problems.push(`${id} names ${adr}, which does not exist`);
      served.set(adr, [...(served.get(adr) ?? []), id]);
    }
  }
}
for (const [adr, status] of adrs) {
  if (!status.startsWith('Superseded') && !served.has(adr)) problems.push(`${adr} serves no requirement`);
}
for (const id of readFileSync('docs/requirements/user-stories.md', 'utf8').match(/\b(?:FR|NFR)-\d{3}\b/g) ?? []) {
  if (!ids.has(id)) problems.push(`a user story names ${id}, which does not exist`);
}

const design = [];
for (const kind of ['components', 'interfaces']) {
  const folder = `docs/design/${kind}`;
  const fields =
    kind === 'components'
      ? ['Path', 'Status', 'Satisfies', 'Constrained by']
      : ['Status', 'Satisfies', 'Constrained by'];
  for (const file of readdirSync(folder)
    .filter((name) => /^(?:CS|DI)-\d{3}-[a-z0-9-]+\.md$/.test(name))
    .sort()) {
    const text = readFileSync(`${folder}/${file}`, 'utf8');
    const id = file.slice(0, 6);
    const name = /^# [A-Z]{2}-\d{3}: (.+)$/m.exec(text)?.[1] ?? '';
    // The header is the list between the title and the first section; a wrapped item continues with two spaces.
    const header = {};
    let last = '';
    for (const line of text.slice(text.indexOf('\n') + 1, text.indexOf('\n## ')).split('\n')) {
      const item = /^- ([A-Za-z ]+): (.+)$/.exec(line);
      if (item) {
        last = item[1];
        header[last] = item[2];
      } else if (/^ {2}\S/.test(line) && last) header[last] += ` ${line.trim()}`;
      else if (line.trim() !== '') problems.push(`${id} has a malformed header line: ${line}`);
    }
    for (const field of fields) if (!header[field]) problems.push(`${id} has no ${field}`);
    const satisfies = header.Satisfies?.match(/\b(?:FR|NFR)-\d{3}\b/g) ?? [];
    const constrained = header['Constrained by']?.match(/ADR-\d{4}/g) ?? [];
    for (const req of satisfies) {
      if (!ids.has(req)) problems.push(`${id} satisfies ${req}, which does not exist`);
      if (awaiting.has(req)) problems.push(`${id} satisfies ${req}, which still awaits its decision`);
    }
    for (const adr of constrained) {
      const status = adrs.get(adr);
      if (status === undefined) problems.push(`${id} is constrained by ${adr}, which does not exist`);
      else if (!status.startsWith('Accepted')) problems.push(`${id} is constrained by ${adr}, which is ${status}`);
    }
    const path = /^`(.+)`$/.exec(header.Path ?? '')?.[1];
    design.push({ id, name, path, file: `${kind}/${file}`, satisfies, constrained });
  }
}
// Every app and package that ADR-0174 lists, except the shared TypeScript configuration, has a spec.
let area = '';
for (const line of readFileSync(`${dir}/ADR-0174.md`, 'utf8').split('\n')) {
  if (/^(apps|packages)\/$/.test(line)) area = line.slice(0, -1);
  const folder = /^ {2}([a-z-]+)\/ /.exec(line)?.[1];
  if (area && folder && !design.some((doc) => doc.path === `${area}/${folder}`)) {
    problems.push(`${area}/${folder} has no component spec`);
  }
}
const workspaces = ['apps', 'packages'].flatMap((area) =>
  existsSync(area) ? readdirSync(area).map((name) => `${area}/${name}`) : [],
);
for (const path of workspaces.filter((dir) => existsSync(`${dir}/package.json`))) {
  if (!existsSync(`${path}/AGENTS.md`)) problems.push(`${path} has no AGENTS.md`);
  const claude = `${path}/CLAUDE.md`;
  if (!existsSync(claude) || readFileSync(claude, 'utf8') !== '@AGENTS.md\n') {
    problems.push(`${claude} must hold only @AGENTS.md`);
  }
}
const by = (req) => design.filter((doc) => doc.satisfies.includes(req)).map((doc) => `[${doc.id}](${doc.file})`);
for (const id of ids) {
  if (
    id.startsWith('FR-') &&
    !dropped.has(id) &&
    !awaiting.has(id) &&
    !design.some((doc) => doc.id.startsWith('CS') && doc.satisfies.includes(id))
  ) {
    problems.push(`${id} has no component`);
  }
}
const sorted = [...ids].sort();
const matrix = [
  '# Design traceability',
  '',
  'Generated by `pnpm run check:traceability --write` from the component specs and dependency interfaces (ADR-0161);',
  'do not edit by hand. A requirement with no design document is met by its ADRs alone, across the repository.',
  '',
  '## Requirements to design',
  '',
  '| Requirement | Met by |',
  '| --- | --- |',
  ...sorted.map((id) => {
    if (dropped.has(id)) return `| ${id} | dropped |`;
    if (awaiting.has(id)) return `| ${id} | awaits its decision |`;
    return `| ${id} | ${by(id).join(', ') || 'ADRs only'} |`;
  }),
  '',
  '## Design to ADRs',
  '',
  '| Document | Name | Constrained by |',
  '| --- | --- | --- |',
  ...design.map((doc) => `| [${doc.id}](${doc.file}) | ${doc.name} | ${doc.constrained.join(', ')} |`),
  '',
].join('\n');
const matrixFile = 'docs/design/traceability.md';
if (process.argv.includes('--write')) writeFileSync(matrixFile, matrix);
else if (readFileSync(matrixFile, 'utf8') !== matrix) {
  problems.push(`${matrixFile} is out of date; run pnpm run check:traceability --write`);
}

if (process.argv.includes('--print')) {
  for (const adr of [...adrs.keys()].sort()) console.log(`${adr}\t${(served.get(adr) ?? ['-']).join(', ')}`);
}
if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(
  `Traceability: ${ids.size} requirements, ${adrs.size} ADRs, ${design.length} design documents; every ADR in force serves a requirement and every functional requirement in scope has a component.`,
);
