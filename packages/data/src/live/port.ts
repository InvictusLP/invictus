/** A Lua script as source: the caller loads it once and runs it by its SHA. */
export type LuaScript = string;

/** One call of a pipeline: a script with its keys and arguments, or a command's words. */
export type LiveCall =
  | Readonly<{ script: LuaScript; keys: readonly string[]; args: readonly string[] }>
  | Readonly<{ words: readonly string[] }>;

/** A failed pipeline retains every call's error and answer in input order. */
export class PipelineError extends Error {
  readonly answers: readonly (readonly [Error | null, unknown])[];

  constructor(cause: Error, answers: readonly (readonly [Error | null, unknown])[]) {
    super(cause.message, { cause });
    this.answers = answers;
    this.name = 'PipelineError';
  }
}

/** What the live code needs of Redis. The caller owns the connection, its credentials and its retries. */
export type LivePort = Readonly<{
  /** Runs a script atomically. */
  run: (script: LuaScript, keys: readonly string[], args: readonly string[]) => Promise<unknown>;
  /** Runs one command, for example `['ZADD', key, '10', 'pool']`. */
  command: (words: readonly string[]) => Promise<unknown>;
  /**
   * Sends the calls in one round trip and returns each one's answer, in order. The calls are not atomic together: each
   * script is atomic alone, and if one fails the others have still run, so a caller sends only calls a retry can repeat.
   * Rejects with a PipelineError carrying all answers and the first failure as its cause; no calls is no trip.
   */
  pipeline: (calls: readonly LiveCall[]) => Promise<readonly unknown[]>;
}>;

/**
 * The part of an ioredis connection the live port uses, written out so that `data` imports no client: the process
 * passes its own connection.
 */
export type RedisConnection = Readonly<{
  eval: (script: string, numKeys: number, ...args: string[]) => Promise<unknown>;
  call: (command: string, ...args: string[]) => Promise<unknown>;
  pipeline: () => Readonly<{
    eval: (script: string, numKeys: number, ...args: string[]) => unknown;
    call: (command: string, ...args: string[]) => unknown;
    exec: () => Promise<readonly (readonly [Error | null, unknown])[] | null>;
  }>;
}>;

/** The live port over a process's Redis connection, which it owns. */
export const livePort = (redis: RedisConnection): LivePort => ({
  run: (script, keys, args) => redis.eval(script, keys.length, ...keys, ...args),
  command: (words) => redis.call(words[0] as string, ...words.slice(1)),
  pipeline: async (calls) => {
    if (calls.length === 0) return [];
    const batch = redis.pipeline();
    for (const call of calls) {
      if ('script' in call) batch.eval(call.script, call.keys.length, ...call.keys, ...call.args);
      else batch.call(call.words[0] as string, ...call.words.slice(1));
    }
    const answers = await batch.exec();
    if (answers === null) throw new Error('Pipeline returned no results');
    if (answers.length !== calls.length) throw new Error('Pipeline result count does not match call count');
    for (const [error] of answers) if (error) throw new PipelineError(error, answers);
    return answers.map(([, answer]) => answer);
  },
});
