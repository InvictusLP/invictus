/** A Lua script as source: the caller loads it once and runs it by its SHA. */
export type LuaScript = string;

/** What the live code needs of Redis. The caller owns the connection, its credentials and its retries. */
export type LivePort = Readonly<{
  /** Runs a script atomically. */
  run: (script: LuaScript, keys: readonly string[], args: readonly string[]) => Promise<unknown>;
  /** Runs one command, for example `['ZADD', key, '10', 'pool']`. */
  command: (words: readonly string[]) => Promise<unknown>;
  publish: (channel: string, message: string) => Promise<unknown>;
}>;
