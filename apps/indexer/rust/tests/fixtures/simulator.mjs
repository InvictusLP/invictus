// Run with Node from this workspace. Hash the trace bytes, including property order.
import { writeFileSync } from 'node:fs';
import { keccak256, stringToHex } from 'viem';
import { defaultSim, simulate } from '../../../tests/sim/run.ts';

const cases = {
  short: { steps: 150 },
  frozen: { steps: 400, pauseRate: 0.02 },
  late: { lateSource: true },
  normal: {},
  halted: { crashRate: 0.3 },
  unaudited: { lateSource: true, audit: false },
  quiet: { lateSource: true, runners: 1, crashRate: 0, lieRate: 0, reorgRate: 0 },
};
const lines = [];
for (const [name, overrides] of Object.entries(cases)) {
  const seeds = ['short', 'frozen', 'late'].includes(name)
    ? Array.from({ length: 100 }, (_, i) => i)
    : name === 'normal'
      ? [1, 2, 3, 4, 5, 6, 7, 8, 1000]
      : [1];
  for (const seed of seeds) {
    const { trace, violations, allHalted } = await simulate(seed, { ...defaultSim, ...overrides });
    if (process.argv[2] === name && Number(process.argv[3]) === seed) {
      console.log(trace);
      process.exit(0);
    }
    lines.push([name, seed, keccak256(stringToHex(trace)), violations.length, allHalted].join(' '));
  }
}
writeFileSync(new URL('simulator.txt', import.meta.url), lines.join('\n') + '\n');
