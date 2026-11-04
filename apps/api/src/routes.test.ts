import { operations } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { built, NOT_IMPLEMENTED, routesFor, routeTable, STREAMED } from './routes.ts';

const ids = operations.map((operation) => operation.operationId);

describe('route table', () => {
  it('holds every operation exactly once, either built, streamed or listed as not implemented', () => {
    const listed = [...Object.keys(built), ...STREAMED, ...NOT_IMPLEMENTED].sort();
    expect(listed).toEqual([...ids].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('binds a handler to exactly the built operations', () => {
    const bound = routeTable.filter(({ bound }) => bound).map(({ operation }) => operation.operationId);
    expect(bound.sort()).toEqual(Object.keys(built).sort());
  });

  it('puts service-only operations on the internal listener alone', () => {
    const publicIds = routesFor('public').map(({ operation }) => operation.operationId);
    const internalIds = routesFor('internal').map(({ operation }) => operation.operationId);
    expect(publicIds).not.toContain('listDeliveries');
    expect(internalIds).toContain('listDeliveries');
    expect(internalIds).not.toContain('createSession');
    expect(publicIds).toContain('createSession');
  });
});
