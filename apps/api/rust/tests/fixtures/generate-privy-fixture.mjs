// Synthetic only: keys exist in memory, only fixture JWKs and signed specimens leave stdout.
import { generateKeyPairSync, sign } from 'node:crypto';

const keypair = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const a = keypair(),
  b = keypair();
const jwk = (pair, kid) => ({ ...pair.publicKey.export({ format: 'jwk' }), kid });
const jwka = jwk(a, 'key-a'),
  jwkb = jwk(b, 'key-b');
const now = Math.floor(Date.now() / 1000);
const audience = 'invictus-local-verifier-fixture';
const subject = 'did:privy:local-fixture-only';
const claims = { iss: 'privy.io', aud: audience, sub: subject, exp: now + 600 };
const header = { alg: 'ES256', kid: 'key-a', typ: 'JWT' };
const json64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const signParts = (h, c, key = a.privateKey) => {
  const text = h + '.' + json64(c);
  const proof = sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return text + '.' + proof;
};
const token = (c = claims, h = header, key = a.privateKey) => signParts(json64(h), c, key);
const valid = token();
const invalid = [
  token({ ...claims, iss: 'different-fixture-issuer' }),
  token({ ...claims, aud: 'wrong-audience' }),
  token({ ...claims, aud: ['wrong-audience'] }),
  token({ ...claims, iss: ['privy.io'] }),
  token({ ...claims, sub: undefined }),
  token({ ...claims, sub: '' }),
  token({ ...claims, sub: 'x'.repeat(257) }),
  token({ ...claims, exp: undefined }),
  token({ ...claims, exp: now + 50.25 }),
  token({ ...claims, exp: Number.MAX_SAFE_INTEGER + 1 }),
  token({ ...claims, nbf: now + 120 }),
  token({ ...claims, nbf: null }),
  token(claims, { ...header, kid: undefined }),
  token(claims, { ...header, kid: 'not-in-keyset' }),
  token(claims, { ...header, kid: 'x'.repeat(129) }),
  token(claims, { ...header, alg: 'HS256' }),
  token(claims, { ...header, alg: 'none' }),
  token(claims, { ...header, crit: ['fixture'] }),
  token(claims, { ...header, jwk: jwka }),
  token(claims, { ...header, typ: 'x'.repeat(600) }),
  token(claims, header, b.privateKey),
  signParts(Buffer.from('{"alg":"ES256","kid":"key-a","kid":"key-a"}').toString('base64url'), claims),
  valid + '.extra',
  'x'.repeat(4097),
  valid.slice(0, valid.lastIndexOf('.') + 1),
];
process.stdout.write(
  JSON.stringify({
    audience,
    subject,
    expires: claims.exp,
    jwks: { keys: [jwkb, jwka] },
    valid: [
      valid,
      token({ ...claims, aud: ['other', audience] }),
      token(claims, { ...header, kid: 'key-b' }, b.privateKey),
    ],
    expired: token({ ...claims, exp: now - 120 }),
    invalid,
  }) + '\n',
);
