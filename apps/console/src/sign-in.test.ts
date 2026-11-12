import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer, SESSION_COOKIE } from './server.ts';
import { defaultAccess } from './settings.ts';
import { registerSignIn, type SignInStore } from './sign-in.ts';

const ORIGIN = 'https://admin.example.org';
const RP = 'admin.example.org';
const CODE = 'e'.repeat(40);
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest();
const b64 = (data: Buffer) => data.toString('base64url');
const quiet = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: () => quiet,
  level: 'info',
  silent: vi.fn(),
} as never;

/** A software authenticator: one ES256 key, user verified, answering as a browser would pass it on. */
function authenticator(origin = ORIGIN) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credentialId = randomBytes(16);
  const cose = Buffer.concat([
    Buffer.from('a50102032620012158', 'hex'),
    Buffer.from([0x20]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from('225820', 'hex'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ]);
  const client = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const counter = (n: number) => Buffer.from([n >>> 24, n >>> 16, n >>> 8, n].map((byte) => byte & 255));
  return {
    id: b64(credentialId),
    register(challenge: string) {
      const authData = Buffer.concat([
        sha(RP),
        Buffer.from([0x45]),
        counter(0),
        Buffer.alloc(16),
        Buffer.from([0, credentialId.length]),
        credentialId,
        cose,
      ]);
      // CBOR map of three: fmt "none", attStmt {}, authData (a byte string of two-byte length).
      const attestation = Buffer.concat([
        Buffer.from('a363666d74646e6f6e656761747453746d74a068617574684461746159', 'hex'),
        Buffer.from([authData.length >> 8, authData.length & 255]),
        authData,
      ]);
      return {
        id: b64(credentialId),
        rawId: b64(credentialId),
        type: 'public-key',
        response: { clientDataJSON: b64(client('webauthn.create', challenge)), attestationObject: b64(attestation) },
        clientExtensionResults: {},
      };
    },
    assert(challenge: string, count: number) {
      const authData = Buffer.concat([sha(RP), Buffer.from([0x05]), counter(count)]);
      const clientData = client('webauthn.get', challenge);
      const signature = createSign('SHA256')
        .update(Buffer.concat([authData, sha(clientData)]))
        .sign(privateKey);
      return {
        id: b64(credentialId),
        rawId: b64(credentialId),
        type: 'public-key',
        response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature) },
        clientExtensionResults: {},
      };
    },
  };
}

/** The database's part in memory: one maintainer, as `seedFirstMaintainer` would list. */
function memory(passkeys = 0) {
  const keys = new Map<string, { passkeyId: string; publicKey: Buffer; signCount: bigint }>();
  const sessions: { maintainerId: string; method: string }[] = [];
  let held = passkeys;
  const store: SignInStore = {
    maintainer: async (login) => (login === 'first@example.org' ? { id: 'm1', name: 'First', passkeys: held } : null),
    addPasskey: async (key) => {
      const id = key.credentialId.toString('base64url');
      if (keys.has(id)) return false;
      keys.set(id, { passkeyId: `p-${keys.size}`, publicKey: key.publicKey, signCount: key.signCount });
      held += 1;
      return true;
    },
    findPasskey: async (credentialId) => {
      const key = keys.get(credentialId.toString('base64url'));
      return key ? { ...key, maintainerId: 'm1', name: 'First', role: 'admin' } : null;
    },
    advanceSignCount: async (passkeyId, count) => {
      const key = [...keys.values()].find((entry) => entry.passkeyId === passkeyId);
      if (!key || !(count > key.signCount || (count === 0n && key.signCount === 0n))) return false;
      key.signCount = count;
      return true;
    },
    openSession: async (session) => {
      sessions.push({ maintainerId: session.maintainerId, method: session.method });
      return 's1';
    },
  };
  return { store, sessions, keys };
}

const open: Awaited<ReturnType<typeof buildServer>>[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((app) => app.close()));
});

async function make(store: SignInStore, enrolmentCode: string | null = CODE) {
  const settings = () => defaultAccess;
  const now = () => new Date('2026-11-09T12:00:00Z');
  const app = await buildServer({
    origin: ORIGIN,
    settings,
    now,
    session: async () => null,
    endSession: async () => true,
    ping: async () => true,
    log: quiet,
    signIn: (instance) =>
      registerSignIn(instance, {
        origin: ORIGIN,
        enrolmentCode: enrolmentCode ?? undefined,
        store,
        settings,
        now,
        log: quiet,
      }),
  });
  open.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const post = (path: string, body: unknown, origin: string = ORIGIN) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(body),
    });
  return { post };
}

type Post = Awaited<ReturnType<typeof make>>['post'];
const enrol = async (post: Post, device: ReturnType<typeof authenticator>) => {
  const options = (await (await post('/auth/enrol/options', { login: 'first@example.org', code: CODE })).json()) as {
    challengeId: string;
    options: { challenge: string };
  };
  return post('/auth/enrol/verify', {
    challengeId: options.challengeId,
    response: device.register(options.options.challenge),
  });
};
const challenge = async (post: Post) =>
  (await (await post('/auth/sign-in/options', {})).json()) as { challengeId: string; options: { challenge: string } };

describe('enrolling the first passkey', () => {
  it('stores the passkey, opens a session and sets the console cookie', async () => {
    const { store, sessions, keys } = memory();
    const { post } = await make(store);
    const response = await enrol(post, authenticator());
    expect(response.status).toBe(204);
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(keys.size).toBe(1);
    expect(sessions).toEqual([{ maintainerId: 'm1', method: 'passkey_enrol' }]);
  });

  it('refuses a wrong code, an unlisted login and a maintainer who already holds a passkey, alike', async () => {
    const wrongCode = await (await make(memory().store)).post('/auth/enrol/options', {
      login: 'first@example.org',
      code: 'x'.repeat(40),
    });
    const unlisted = await (await make(memory().store)).post('/auth/enrol/options', {
      login: 'who@example.org',
      code: CODE,
    });
    const held = await (await make(memory(1).store)).post('/auth/enrol/options', {
      login: 'first@example.org',
      code: CODE,
    });
    const off = await (await make(memory().store, null)).post('/auth/enrol/options', {
      login: 'first@example.org',
      code: CODE,
    });
    expect([wrongCode.status, unlisted.status, held.status, off.status]).toEqual([403, 403, 403, 403]);
  });

  it('refuses an answer from another origin and an answer given twice', async () => {
    const { store, keys } = memory();
    const { post } = await make(store);
    const options = (await (await post('/auth/enrol/options', { login: 'first@example.org', code: CODE })).json()) as {
      challengeId: string;
      options: { challenge: string };
    };
    const foreign = authenticator('https://evil.example');
    const bad = await post('/auth/enrol/verify', {
      challengeId: options.challengeId,
      response: foreign.register(options.options.challenge),
    });
    expect(bad.status).toBe(403);
    expect(keys.size).toBe(0);
    const again = await post('/auth/enrol/verify', {
      challengeId: options.challengeId,
      response: authenticator().register(options.options.challenge),
    });
    expect(again.status).toBe(403);
  });
});

describe('signing in', () => {
  it('opens a session for a passkey whose counter rises, and says who signed in', async () => {
    const { store, sessions } = memory();
    const { post } = await make(store);
    const device = authenticator();
    await enrol(post, device);
    const first = await challenge(post);
    const response = await post('/auth/sign-in/verify', {
      challengeId: first.challengeId,
      response: device.assert(first.options.challenge, 1),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'First', role: 'admin' });
    expect(response.headers.get('set-cookie')).toContain(SESSION_COOKIE);
    expect(sessions.at(-1)).toEqual({ maintainerId: 'm1', method: 'passkey' });
  });

  it('refuses a replayed assertion: a used challenge, and a counter that did not rise', async () => {
    const { store } = memory();
    const { post } = await make(store);
    const device = authenticator();
    await enrol(post, device);
    const first = await challenge(post);
    const signed = device.assert(first.options.challenge, 5);
    expect((await post('/auth/sign-in/verify', { challengeId: first.challengeId, response: signed })).status).toBe(200);
    expect((await post('/auth/sign-in/verify', { challengeId: first.challengeId, response: signed })).status).toBe(403);
    const second = await challenge(post);
    const stale = await post('/auth/sign-in/verify', {
      challengeId: second.challengeId,
      response: device.assert(second.options.challenge, 5),
    });
    expect(stale.status).toBe(403);
  });

  it('refuses an unknown passkey, an assertion for another challenge and one from another origin', async () => {
    const { store } = memory();
    const { post } = await make(store);
    const device = authenticator();
    await enrol(post, device);
    const stranger = authenticator();
    const one = await challenge(post);
    expect(
      (
        await post('/auth/sign-in/verify', {
          challengeId: one.challengeId,
          response: stranger.assert(one.options.challenge, 1),
        })
      ).status,
    ).toBe(403);
    const two = await challenge(post);
    expect(
      (await post('/auth/sign-in/verify', { challengeId: two.challengeId, response: device.assert('another', 1) }))
        .status,
    ).toBe(403);
    const three = await challenge(post);
    const spoof = authenticator('https://evil.example');
    expect(
      (
        await post('/auth/sign-in/verify', {
          challengeId: three.challengeId,
          response: spoof.assert(three.options.challenge, 1),
        })
      ).status,
    ).toBe(403);
  });

  it('refuses a request from another origin before it reaches the ceremony', async () => {
    const { post } = await make(memory().store);
    expect((await post('/auth/sign-in/options', {}, 'https://evil.example')).status).toBe(403);
  });
});
