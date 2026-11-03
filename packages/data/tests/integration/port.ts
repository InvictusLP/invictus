import type { Redis } from 'ioredis';
import type { LivePort } from '../../src/index.ts';

/** The live port over a real connection; the app does the same with its own credentials and script loading. */
export function redisPort(redis: Redis): LivePort {
  return {
    run: (script, keys, args) => redis.eval(script, keys.length, ...keys, ...args),
    command: (words) => redis.call(words[0] as string, ...(words.slice(1) as string[])),
    publish: (channel, message) => redis.publish(channel, message),
  };
}
