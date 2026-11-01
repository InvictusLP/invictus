import { EnvError } from '@invictus/config';
import config from '../config.ts';
import { buildRegistry, ConfigError, selectChains } from './engine/registry.ts';
import { loadEnv } from './env.ts';

try {
  const env = loadEnv();
  const registry = selectChains(buildRegistry(config), env.INDEXER_CHAINS);
  process.stdout.write(
    `indexer ${env.INVICTUS_ENV}: ${registry.chains.length} chains, ${registry.pairs.length} pairs\n`,
  );
} catch (error) {
  // A bad configuration stops the process at start with its reason, not a stack.
  if (!(error instanceof ConfigError || error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
