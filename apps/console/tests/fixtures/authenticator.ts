import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

export const ORIGIN = 'https://admin.example.org';
const RP = 'admin.example.org';
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest();
const b64 = (data: Buffer) => data.toString('base64url');

/** A software authenticator: one ES256 key, user verified, answering as a browser would pass it on. */
export function authenticator(origin = ORIGIN) {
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
    /** The public key as the library stores it (COSE), for a store that holds it without a registration. */
    publicKeyCose: cose,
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
