import type pg from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The connection of such a transaction. */
export type PrivateClient = pg.PoolClient;

/** A transaction scoped to one principal: row-level security shows it that principal's rows and no others. */
export type Db = <T>(principal: string, run: (client: pg.PoolClient) => Promise<T>) => Promise<T>;

/**
 * The only way to a private query: the transaction sets `app.principal_id` for its own life (`SET LOCAL`), so the
 * setting cannot outlive the request on a pooled connection. A value that is not a uuid never reaches the database.
 */
export const privateDb =
  (pool: pg.Pool): Db =>
  async (principal, run) => {
    if (!UUID.test(principal)) throw new TypeError('not a principal id');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.principal_id', $1, true)", [principal]);
      const result = await run(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
