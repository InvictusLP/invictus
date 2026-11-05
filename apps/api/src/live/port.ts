import type { LivePort } from '@invictus/data';
import type { Redis } from 'ioredis';

/** The Redis commands and scripts the shared live helpers run, on this process's connection. */
export const livePort = (redis: Redis): LivePort => ({
  run: (script, keys, args) => redis.eval(script, keys.length, ...keys, ...args),
  command: (words) => redis.call(words[0] as string, ...words.slice(1)),
});
