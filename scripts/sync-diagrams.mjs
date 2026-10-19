// ADR-0160: a diagram's source is its `.mmd` file under docs/design/diagrams. A Markdown file shows it in a mermaid
// block preceded by `<!-- diagram: <name> -->`; this script copies each source into its blocks, and `--check` fails
// when a block differs from its source or names a source that does not exist.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const dir = 'docs/design/diagrams';
const check = process.argv.includes('--check');
const block = /<!-- diagram: ([a-z0-9-]+) -->\n```mermaid\n[\s\S]*?```/g;
const problems = [];
const used = new Set();

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.md'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean);
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const synced = text.replace(block, (whole, name) => {
    const source = `${dir}/${name}.mmd`;
    if (!existsSync(source)) {
      problems.push(`${file} shows ${name}, which has no ${source}`);
      return whole;
    }
    used.add(name);
    return `<!-- diagram: ${name} -->\n\`\`\`mermaid\n${readFileSync(source, 'utf8')}\`\`\``;
  });
  if (synced === text) continue;
  if (check) problems.push(`${file} differs from its diagram sources; run pnpm run sync:diagrams`);
  else writeFileSync(file, synced);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Diagrams: ${used.size} sources shown in Markdown, all in sync.`);
