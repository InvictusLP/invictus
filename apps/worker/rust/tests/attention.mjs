import { writeFileSync } from 'node:fs';
import { attended, trim } from '@invictus/data';

const commands = [];
const live = {
  command: async (args) => {
    commands.push(args);
    return [];
  },
};
const chain = 'eip155:8453';
await trim(live, 'local', chain, 1700000000123);
for (const level of ['hot', 'warm', 'cooling']) await attended(live, 'local', level, chain, 1700000000123, 5, 5);
writeFileSync(new URL('fixtures/attention.json', import.meta.url), `${JSON.stringify(commands, null, 2)}\n`);
