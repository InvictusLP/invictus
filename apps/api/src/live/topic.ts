import { poolPathParamsSchema } from '@invictus/contracts';
import type pg from 'pg';
import { AppError } from '../http/problem.ts';
import { findPool } from '../reads/pool-path.ts';

/** The pool id a topic `pool/<chain>/<protocol>/<variant>/<deployment>/<key>` names, or undefined when none is stored. */
export async function poolOfTopic(db: Pick<pg.Pool, 'query'>, topic: string): Promise<string | undefined> {
  const [, chain, protocol, variant, deployment, poolKey] = topic.split('/');
  const path = poolPathParamsSchema.safeParse({ chain, protocol, variant, deployment, poolKey });
  if (!path.success) return undefined;
  try {
    return (await findPool(db, path.data)).poolId;
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return undefined;
    throw error;
  }
}
