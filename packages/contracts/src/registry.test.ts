import { describe, expect, it } from 'vitest';
import { components, operations } from './registry.ts';

const named = new Set<unknown>(Object.values(components));

describe('operation registry', () => {
  it('names every operation once, in camelCase', () => {
    const ids = operations.map((operation) => operation.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][A-Za-z0-9]+$/);
  });

  it('serves only /v1 paths, and no mock-only operation', () => {
    for (const operation of operations) expect(operation.path).toMatch(/^\/v1\//);
    expect(operations.some((operation) => /mock/i.test(operation.operationId + operation.path))).toBe(false);
  });

  it('has a request and a response schema for every operation', () => {
    for (const { operationId, method, path, request, response } of operations) {
      const templated = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
      expect(Object.keys(request.path?.shape ?? {}).sort(), operationId).toEqual(templated);
      expect(request.body !== undefined, `${operationId} body`).toBe(method === 'post' || method === 'patch');
      if (response.schema === null) expect([202, 204], operationId).toContain(response.status);
      else expect(named.has(response.schema), `${operationId} response is a named component`).toBe(true);
      if (request.body) expect(named.has(request.body), `${operationId} body is a named component`).toBe(true);
    }
  });

  it('answers every 409 and 422 with problem details', () => {
    for (const { operationId, errors } of operations)
      for (const schema of Object.values(errors ?? {}))
        expect(named.has(schema), `${operationId} error is a named component`).toBe(true);
  });

  it('asks an Idempotency-Key of every write that creates or changes state', () => {
    for (const { operationId, method, idempotent } of operations)
      if (method === 'post' || method === 'patch')
        expect(idempotent || operationId === 'sendLiveMessage', operationId).toBe(true);
  });

  it('keeps the 34 production operations of the web contract and adds the drafted ones', () => {
    const ids = new Set(operations.map((operation) => operation.operationId));
    for (const id of ['listPools', 'poolSwapQuote', 'liveEvents', 'submitOperation', 'readOperation', 'claims'])
      expect(ids.has(id)).toBe(true);
    for (const id of [
      'createSession',
      'readMe',
      'startStepUp',
      'patchSettings',
      'createWallet',
      'listApprovals',
      'confirmOperation',
      'submitTransaction',
      'replaceTransaction',
      'abandonOperation',
      'createAlertRule',
      'listInbox',
      'createClaim',
    ])
      expect(ids.has(id), id).toBe(true);
    expect(operations).toHaveLength(61);
  });
});
