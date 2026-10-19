// ADR-0151: requirements trace to ADRs and stories trace to requirements. Fails when an ADR that is not superseded is
// served by no requirement, when a requirement names an ADR that does not exist, or when a story names a requirement
// that does not exist. `--print` lists, for each ADR, the requirements it serves.
import { readdirSync, readFileSync } from 'node:fs';

const dir = 'docs/decisions';
const adrs = new Map();
for (const file of readdirSync(dir).filter((name) => /^ADR-\d{4}\.md$/.test(name))) {
  const text = readFileSync(`${dir}/${file}`, 'utf8');
  adrs.set(file.slice(0, 8), /^- Status: (.+)$/m.exec(text)?.[1] ?? '');
}

const served = new Map();
const ids = new Set();
const problems = [];
for (const file of ['functional.md', 'nonfunctional.md']) {
  for (const line of readFileSync(`docs/requirements/${file}`, 'utf8').split('\n')) {
    const id = /^\| ((?:FR|NFR)-\d{3}) \|/.exec(line)?.[1];
    if (!id) continue;
    if (ids.has(id)) problems.push(`${id} is defined twice`);
    ids.add(id);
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

if (process.argv.includes('--print')) {
  for (const adr of [...adrs.keys()].sort()) console.log(`${adr}\t${(served.get(adr) ?? ['-']).join(', ')}`);
}
if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Traceability: ${ids.size} requirements, ${adrs.size} ADRs, every ADR in force serves a requirement.`);
