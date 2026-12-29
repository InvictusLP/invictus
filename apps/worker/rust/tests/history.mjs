import { writeFileSync } from 'node:fs';
import { planHistory } from '../../src/jobs/pool-history/plan.ts';

const day = 86400;
const range = (from, to) => ({ from: from * day, to: to * day });
const cases = [
  {},
  { ownStart: 90 * day + 3600 },
  { ownStart: 90 * day, createdAt: 87 * day + 5 },
  { ownStart: 90 * day, held: { history: [range(85, 90)], provider: [range(75, 80)] } },
  { ownStart: 90 * day, held: { history: [range(70, 80)], provider: [range(73, 90)] } },
  { ownStart: 90 * day + 10, createdAt: 90 * day },
];
const vectors = cases.map((options) => {
  const input = { now: 100 * day, replayDays: 7, providerDays: 30, held: { history: [], provider: [] }, ...options };
  return { input, expected: planHistory(input) };
});
writeFileSync(new URL('fixtures/history.json', import.meta.url), JSON.stringify(vectors));
