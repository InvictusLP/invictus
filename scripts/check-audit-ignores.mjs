// ADR-0013: an ignored advisory carries a review date at most 30 days ahead and a reason, as in
//   - GHSA-xxxx-xxxx-xxxx # 2026-11-18 no patched release; reached only by the build
// Fails when an entry lacks them, is dated too far ahead, or is past its review date.
import { readFileSync } from 'node:fs';

const DAY = 86_400_000;
const lines = readFileSync('pnpm-workspace.yaml', 'utf8').split('\n');
const start = lines.findIndex((line) => /^\s+ignore:/.test(line));
const entries = [];
for (let i = start + 1; start >= 0 && i < lines.length && /^\s+-/.test(lines[i]); i++) entries.push(lines[i].trim());

const today = new Date(new Date().toISOString().slice(0, 10)).getTime();
const problems = entries.flatMap((entry) => {
  const m = entry.match(/^- (GHSA-[\w-]+) # (\d{4}-\d{2}-\d{2}) (\S.*)$/);
  if (!m) return [`${entry}: needs "# YYYY-MM-DD reason"`];
  const review = new Date(m[2]).getTime();
  if (review < today) return [`${m[1]}: review date ${m[2]} has passed`];
  if (review > today + 30 * DAY) return [`${m[1]}: review date ${m[2]} is more than 30 days ahead`];
  return [];
});
if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Ignored advisories: ${entries.length}, all within their review dates.`);
