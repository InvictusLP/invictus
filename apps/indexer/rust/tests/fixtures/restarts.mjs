import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { defaultRuntimeSettings } from '../../../src/engine/runtime/settings.ts';
import { supervise } from '../../../src/engine/runtime/supervisor.ts';

const rows = [];
for (const [draw, durations] of [
  [0, [0, 0, 0, 0, 0]],
  [0.9999999, [30000, 30000, 30000, 30000, 600000, 1000]],
  [0.5, Array(7).fill(150000)],
  [0.9999999, Array(7).fill(155000)],
]) {
  const stop = new AbortController();
  let now = 0;
  let count = 0;
  const waits = [];
  const result = await supervise(
    {
      chain: 'eip155:4663',
      settings: () => defaultRuntimeSettings,
      clock: {
        now: () => now,
        random: () => draw,
        sleep: async (ms) => {
          now += ms;
        },
      },
      run: async () => {
        if (count === durations.length) return stop.abort();
        now += durations[count++];
        throw Error('crash');
      },
      onCrash: ({ restartInMs }) => waits.push(restartInMs),
      onHalt: () => waits.push(null),
    },
    stop.signal,
  );
  rows.push({ draw, durations, waits, result });
}
const file = new URL('restarts.json', import.meta.url);
const vectors = { settings: defaultRuntimeSettings, rows };
if (!existsSync(file) || !isDeepStrictEqual(JSON.parse(readFileSync(file, 'utf8')), vectors)) {
  writeFileSync(file, `${JSON.stringify(vectors, null, 2)}\n`);
}
