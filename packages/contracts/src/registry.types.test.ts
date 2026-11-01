import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { OperationById, OperationId } from './index.ts';
import type { poolDetailSchema } from './public/pool-detail.ts';
import { operations } from './registry.ts';

describe('typed registry', () => {
  it('keeps the exact auth and response schema of an operation', () => {
    expectTypeOf<OperationById<'getPool'>['auth']>().toEqualTypeOf<'none'>();
    expectTypeOf<OperationById<'getPool'>['response']['schema']>().toEqualTypeOf<typeof poolDetailSchema>();
    expectTypeOf<z.output<OperationById<'getPool'>['response']['schema']>>().toEqualTypeOf<
      z.output<typeof poolDetailSchema>
    >();
    expectTypeOf<OperationById<'getMe'>['auth']>().toEqualTypeOf<'session'>();
    expectTypeOf<OperationById<'deleteAlertRule'>['response']['schema']>().toEqualTypeOf<null>();
    expectTypeOf<OperationById<'getMe'>['request']['body']>().toEqualTypeOf<undefined>();
    expectTypeOf<OperationById<'deleteAlertRule'>['auth']>().toEqualTypeOf<'session'>();
    expectTypeOf<OperationById<'deleteAlertRule'>['idempotent']>().toEqualTypeOf<false>();
    expectTypeOf<OperationById<'createAlertRule'>['idempotent']>().toEqualTypeOf<true>();
  });

  it('rejects an id the registry does not have', () => {
    // @ts-expect-error 'noSuchOperation' is not an operation id
    type Unknown = OperationById<'noSuchOperation'>;
    expectTypeOf<'getPool'>().toExtend<OperationId>();
    expectTypeOf<'noSuchOperation'>().not.toExtend<OperationId>();
    expectTypeOf<Unknown>().toBeNever();
  });

  it('lists every id as a literal', () => {
    expectTypeOf(operations[0].operationId).toEqualTypeOf<'listPools'>();
  });
});
