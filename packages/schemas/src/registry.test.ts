import { describe, expect, it } from 'vitest';
import { components, operations } from './registry.ts';

const named = new Set<unknown>(Object.values(components));

describe('operation registry', () => {
  it('names every operation once, verb first, in camelCase, and describes it', () => {
    const ids = operations.map((operation) => operation.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    // The verb says what the operation does: an agent picks a tool by this name.
    const verbs =
      'list|get|search|estimate|quote|stream|send|create|update|delete|remove|rename|revoke|end|start|finish|' +
      'accept|sync|check|claim|submit|confirm|replace|abandon|mark|ack';
    for (const id of ids) expect(id).toMatch(new RegExp(`^(${verbs})[A-Z][A-Za-z0-9]*$`));
    for (const { operationId, method, summary, description } of operations) {
      expect(summary.length, operationId).toBeLessThanOrEqual(80);
      expect(description.length, operationId).toBeGreaterThan(summary.length);
      // A read is listed, got, searched, estimated, quoted or streamed; a write never is.
      expect(/^(list|get|search|estimate|quote|stream|check)/.test(operationId), operationId).toBe(method === 'get');
    }
  });

  it('serves only /v1 paths, and no mock-only operation', () => {
    for (const operation of operations) expect(operation.path).toMatch(/^\/v1\//);
    expect(operations.some((operation) => /mock/i.test(operation.operationId + operation.path))).toBe(false);
  });

  it('has a request and a response schema for every operation', () => {
    for (const { operationId, method, path, request, response } of operations) {
      const templated = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
      expect(Object.keys(request.path?.shape ?? {}).sort(), operationId).toEqual(templated);
      if (method === 'patch') expect(request.body, `${operationId} body`).toBeDefined();
      if (method === 'get' || method === 'delete') expect(request.body, `${operationId} body`).toBeUndefined();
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
      if (method === 'post' || method === 'patch') expect(idempotent, operationId).toBe(true);
  });

  it('keeps the 34 production operations of the web contract and adds the drafted ones', () => {
    const ids = new Set<string>(operations.map((operation) => operation.operationId));
    for (const id of [
      'listDeliveries',
      'ackDelivery',
      'listPools',
      'quoteSwap',
      'streamLiveEvents',
      'submitOperation',
      'getOperation',
      'listClaims',
    ])
      expect(ids.has(id)).toBe(true);
    for (const id of [
      'createSession',
      'getMe',
      'startStepUp',
      'updateSettings',
      'createWallet',
      'listApprovals',
      'confirmOperation',
      'submitTransaction',
      'replaceTransaction',
      'abandonOperation',
      'createAlertRule',
      'listInbox',
      'createClaim',
      'getToken',
      'getExchangeRates',
    ])
      expect(ids.has(id), id).toBe(true);
    expect(operations).toHaveLength(79);
  });

  it('pins who may call an operation for a user: a write is session-only unless listed', () => {
    const listed = [
      'abandonOperation',
      'confirmOperation',
      'createAlertRule',
      'deleteAlertRule',
      'markInboxRead',
      'submitOperation',
      'updateAlertRule',
      'updateSettings',
    ];
    const callers = (id: string) => operations.find((operation) => operation.operationId === id)?.callers;
    for (const { operationId, method, auth, callers } of operations) {
      if (auth === 'service') expect(callers, operationId).toEqual(['service']);
      else if (method !== 'get')
        expect(callers, operationId).toEqual(
          listed.includes(operationId) ? ['session', 'service', 'key:trade'] : ['session'],
        );
      else if (auth === 'none') expect(callers, operationId).toEqual(['session', 'service', 'key:read', 'key:trade']);
      else expect(callers, operationId).toEqual(['session', 'service', 'key:read']);
    }
    // The ones that are the web's alone, by name.
    for (const id of [
      'createSession',
      'deleteSession',
      'syncIdentities',
      'acceptConsent',
      'startStepUp',
      'createWallet',
      'createClaim',
      'claimUsername',
      'claimReferralCode',
      'submitTransaction',
      'replaceTransaction',
    ])
      expect(callers(id), id).toEqual(['session']);
  });

  it('serves the Telegram deliveries to the service credential only', () => {
    const service = operations.filter((operation) => operation.auth === 'service');
    expect(service.map((operation) => operation.operationId).sort()).toEqual([
      'ackDelivery',
      'createTelegramLink',
      'getTelegramPosition',
      'getTelegramResult',
      'getTelegramRule',
      'getTelegramStatus',
      'listDeliveries',
      'listTelegramInbox',
      'listTelegramPositions',
      'listTelegramRules',
      'listTelegramSessions',
      'listTelegramWallets',
      'markTelegramInboxRead',
      'markTelegramUnreachable',
      'removeTelegramLink',
      'updateTelegramRule',
    ]);
    const ack = service.find((operation) => operation.operationId === 'ackDelivery');
    expect(ack?.path).toBe('/v1/telegram/deliveries/{id}/ack');
    expect([ack?.method, ack?.idempotent, ack?.response.status]).toEqual(['post', true, 204]);
  });

  it('serves live as one WebSocket upgrade and no path names a connection', () => {
    expect(operations.some((operation) => operation.path.includes('{connection}'))).toBe(false);
    const live = operations.find((operation) => operation.operationId === 'streamLiveEvents');
    expect(live?.response).toMatchObject({ status: 101, stream: 'websocket' });
    for (const schema of live?.response.status === 101 ? [live.response.schema, live.response.clientSchema] : [])
      expect(named.has(schema)).toBe(true);
  });
});
