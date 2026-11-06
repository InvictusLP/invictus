import { createHmac } from 'node:crypto';
import { exportJWK, generateKeyPair, type JSONWebKeySet, type JWK, SignJWT } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { AccessTokenError, createAccessTokenVerifier } from './access-token.ts';

const issuer = 'privy.io';
const audience = 'app-1';
const NOW = 1_800_000_000_000;

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const sign = (claims: { aud?: string; iss?: string; exp?: number; nbf?: number } = {}, kid = 'k1') => {
    const jwt = new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid }).setSubject('did:privy:1');
    jwt.setIssuer(claims.iss ?? issuer).setAudience(claims.aud ?? audience);
    jwt.setIssuedAt(NOW / 1000 - 10).setExpirationTime(claims.exp ?? NOW / 1000 + 600);
    if (claims.nbf) jwt.setNotBefore(claims.nbf);
    return jwt.sign(privateKey);
  };
  const fetchKeys = vi.fn(async (): Promise<JSONWebKeySet> => ({ keys: [jwk] }));
  let clock = NOW;
  const verify = createAccessTokenVerifier({ issuer, audience, fetchKeys, now: () => clock });
  return { sign, verify, fetchKeys, jwk, advance: (ms: number) => (clock += ms) };
}

const refused = async (promise: Promise<unknown>, reason: string) => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessTokenError);
  expect((error as AccessTokenError).reason).toBe(reason);
};

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('verifyAccessToken', () => {
  it('accepts a valid token and returns the user id', async () => {
    const { sign, verify } = await setup();
    expect(await verify(await sign())).toEqual({ userId: 'did:privy:1', expiresAt: NOW / 1000 + 600 });
  });

  it('refuses an expired token', async () => {
    const { sign, verify } = await setup();
    await refused(verify(await sign({ exp: NOW / 1000 - 60 })), 'expired');
  });

  it('refuses a token not yet valid, a wrong audience and a wrong issuer', async () => {
    const { sign, verify } = await setup();
    await refused(verify(await sign({ nbf: NOW / 1000 + 3600 })), 'invalid');
    await refused(verify(await sign({ aud: 'other-app' })), 'invalid');
    await refused(verify(await sign({ iss: 'evil.example' })), 'invalid');
  });

  it('refuses alg none', async () => {
    const { verify } = await setup();
    const token = `${b64({ alg: 'none', kid: 'k1' })}.${b64({ sub: 'x', iss: issuer, aud: audience, exp: NOW / 1000 + 60 })}.`;
    await refused(verify(token), 'invalid');
  });

  it('refuses HS256 signed with the public key as the secret', async () => {
    const { verify, jwk } = await setup();
    const head = b64({ alg: 'HS256', kid: 'k1' });
    const body = b64({ sub: 'x', iss: issuer, aud: audience, exp: NOW / 1000 + 60 });
    const sig = createHmac('sha256', JSON.stringify(jwk)).update(`${head}.${body}`).digest('base64url');
    await refused(verify(`${head}.${body}.${sig}`), 'invalid');
  });

  it('refuses garbage and a token with a tampered signature', async () => {
    const { sign, verify } = await setup();
    await refused(verify('not-a-token'), 'invalid');
    const token = await sign();
    await refused(verify(`${token.slice(0, -4)}AAAA`), 'invalid');
  });

  it('reads the key set once for a known kid and at most once a minute for unknown ones', async () => {
    const { sign, verify, fetchKeys, advance } = await setup();
    await verify(await sign());
    await verify(await sign());
    expect(fetchKeys).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) await refused(verify(await sign({}, `made-up-${i}`)), 'invalid');
    expect(fetchKeys).toHaveBeenCalledTimes(1);
    advance(61_000);
    await refused(verify(await sign({}, 'made-up-late')), 'invalid');
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });

  it('stops trusting a key the vendor withdrew once the key set is older than its limit', async () => {
    const { sign, verify, fetchKeys, advance } = await setup();
    const token = await sign();
    await verify(token);
    fetchKeys.mockResolvedValueOnce({ keys: [] });
    advance(601_000);
    await refused(verify(token), 'invalid');
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });

  it('keeps expired keys stale after failed refreshes for a still-valid known-kid token', async () => {
    const { sign, verify, fetchKeys, advance } = await setup();
    const token = await sign({ exp: NOW / 1000 + 3600 });
    await verify(token);
    advance(600_000);
    fetchKeys.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('still down'));
    await refused(verify(token), 'keys-unavailable');
    await refused(verify(token), 'keys-unavailable');
    expect(fetchKeys).toHaveBeenCalledTimes(2);
    advance(60_000);
    await refused(verify(token), 'keys-unavailable');
    expect(fetchKeys).toHaveBeenCalledTimes(3);
    advance(60_000);
    fetchKeys.mockResolvedValueOnce({ keys: [] });
    await refused(verify(token), 'invalid');
    expect(fetchKeys).toHaveBeenCalledTimes(4);
  });

  it('throttles unknown-kid refresh attempts even when a read fails', async () => {
    const { sign, verify, fetchKeys, advance } = await setup();
    await verify(await sign());
    advance(60_000);
    fetchKeys.mockRejectedValueOnce(new Error('down'));
    await refused(verify(await sign({}, 'unknown')), 'keys-unavailable');
    await refused(verify(await sign({}, 'another-unknown')), 'invalid');
    expect(fetchKeys).toHaveBeenCalledTimes(2);
    advance(60_000);
    await refused(verify(await sign({}, 'unknown')), 'invalid');
    expect(fetchKeys).toHaveBeenCalledTimes(3);
  });

  it('refuses an oversized token and a header with another alg or no kid, without reading keys', async () => {
    const { verify, fetchKeys } = await setup();
    await refused(verify(`${b64({ alg: 'ES256', kid: 'k1' })}.${'a'.repeat(5000)}.x`), 'invalid');
    await refused(verify(`${b64({ alg: 'ES256' })}.e30.x`), 'invalid');
    await refused(verify(`${b64({ alg: 'ES256', kid: 'k1', pad: 'a'.repeat(600) })}.e30.x`), 'invalid');
    expect(fetchKeys).not.toHaveBeenCalled();
  });

  it('refuses a signed token whose sub is not a text', async () => {
    const { verify, jwk } = await setup();
    void jwk;
    const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
    const key = { ...(await exportJWK(publicKey)), kid: 'k2', alg: 'ES256' };
    const v = createAccessTokenVerifier({ issuer, audience, fetchKeys: async () => ({ keys: [key] }), now: () => NOW });
    const token = await new SignJWT({ sub: 7 } as never)
      .setProtectedHeader({ alg: 'ES256', kid: 'k2' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setExpirationTime(NOW / 1000 + 60)
      .sign(privateKey);
    await refused(v(token), 'invalid');
    void verify;
  });

  it('fails closed when the key set cannot be read', async () => {
    const { sign, fetchKeys } = await setup();
    fetchKeys.mockRejectedValueOnce(new Error('down'));
    const verify = createAccessTokenVerifier({ issuer, audience, fetchKeys, now: () => NOW });
    await refused(verify(await sign()), 'keys-unavailable');
  });

  it('does not trust an expired key set when the read that should renew it fails', async () => {
    const { sign, verify, fetchKeys, advance } = await setup();
    const token = await sign();
    await verify(token);
    advance(601_000);
    fetchKeys.mockRejectedValue(new Error('down'));
    await refused(verify(token), 'keys-unavailable');
    advance(1_000);
    await refused(verify(token), 'keys-unavailable');
    expect(fetchKeys).toHaveBeenCalledTimes(2);
    advance(60_000);
    fetchKeys.mockResolvedValue({ keys: [] });
    await refused(verify(token), 'invalid');
  });

  it('reads again after a fetchKeys that throws before it returns a promise', async () => {
    const { sign, jwk } = await setup();
    let clock = NOW;
    const fetchKeys = vi.fn((): Promise<JSONWebKeySet> => {
      throw new Error('sync');
    });
    const verify = createAccessTokenVerifier({ issuer, audience, fetchKeys, now: () => clock });
    const token = await sign();
    await refused(verify(token), 'keys-unavailable');
    clock += 61_000;
    fetchKeys.mockImplementation(async () => ({ keys: [jwk] }));
    expect((await verify(token)).userId).toBe('did:privy:1');
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });

  it('does not cache a key set that is malformed or has too many keys', async () => {
    const { sign, jwk } = await setup();
    let clock = NOW;
    const answers: unknown[] = [{ keys: 'nope' }, { keys: Array.from({ length: 33 }, () => jwk) }, { keys: [jwk] }];
    const fetchKeys = vi.fn(async () => answers.shift() as JSONWebKeySet);
    const verify = createAccessTokenVerifier({ issuer, audience, fetchKeys, now: () => clock });
    const token = await sign();
    await refused(verify(token), 'keys-unavailable');
    clock += 61_000;
    await refused(verify(token), 'keys-unavailable');
    clock += 61_000;
    expect((await verify(token)).userId).toBe('did:privy:1');
    expect(fetchKeys).toHaveBeenCalledTimes(3);
  });

  it('reads once for callers that arrive together, and keeps the newest answer', async () => {
    const { sign, jwk } = await setup();
    let release: (set: JSONWebKeySet) => void = () => undefined;
    const fetchKeys = vi.fn(() => new Promise<JSONWebKeySet>((resolve) => (release = resolve)));
    const verify = createAccessTokenVerifier({ issuer, audience, fetchKeys, now: () => NOW });
    const token = await sign();
    const all = Promise.all([verify(token), verify(token), verify(token)]);
    await vi.waitFor(() => expect(fetchKeys).toHaveBeenCalledTimes(1));
    release({ keys: [jwk] });
    expect((await all).map((claims) => claims.userId)).toEqual(['did:privy:1', 'did:privy:1', 'did:privy:1']);
    expect(fetchKeys).toHaveBeenCalledTimes(1);
  });
});
