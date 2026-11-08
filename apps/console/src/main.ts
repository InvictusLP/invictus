import { EnvError } from '@invictus/config';
import { createLogger } from '@invictus/observability';
import pg from 'pg';
import { loadEnv } from './env.ts';
import { findMaintainer } from './maintainers.ts';
import { buildServer } from './server.ts';
import { tailscaleWhois } from './tailnet.ts';

try {
  const env = loadEnv();
  const log = createLogger({
    service: 'console',
    role: 'console',
    version: process.env.npm_package_version ?? '0',
    env: env.INVICTUS_ENV,
    secrets: [],
  });
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: 4,
    statement_timeout: 2000,
    connectionTimeoutMillis: 2000,
    query_timeout: 3000,
  });
  pool.on('error', (error) => log.error({ err: error }, 'postgres pool error'));
  const app = await buildServer({
    whois: tailscaleWhois(env.TAILSCALE_SOCKET),
    findMaintainer: (login) => findMaintainer(pool, login),
    ping: () =>
      pool.query('select 1').then(
        () => true,
        () => false,
      ),
    log,
  });
  await app.listen({ host: env.CONSOLE_HOST, port: env.CONSOLE_PORT });
  const stop = async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());
} catch (error) {
  // An environment error names variables, never their values.
  console.error(error instanceof EnvError ? error.message : 'console failed to start');
  process.exit(1);
}
