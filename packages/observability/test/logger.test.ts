import { describe, expect, it } from 'vitest';
import { createLogger, redactText } from '../src/index.ts';

const CANARY_A = 'k9f3a7c1d2b84e6f9a0b1c2d3e4f5a6b';
const CANARY_B = 'p4ssw0rd-hunter2';
const CANARY_E = 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig';
const CANARY_C = 'ak_live_0123456789abcdef';
const CANARY_D = 'telegram-bot-secret-value';

const capture = () => {
  const lines: string[] = [];
  const destination = { write: (line: string) => void lines.push(line) };
  return { lines, destination };
};

describe('logger', () => {
  it('writes none of the secrets of a dRPC URL, an Authorization header or an apiKey query', () => {
    const { lines, destination } = capture();
    const log = createLogger({
      service: 'api',
      role: 'api',
      version: '1',
      env: 'local',
      secrets: [CANARY_D],
      destination,
      clock: { now: () => 1_700_000_000_000 },
    });
    const url = `https://user:${CANARY_B}@lb.drpc.org/ogrpc?network=base&dkey=${CANARY_A}`;
    log.info(
      {
        url,
        alchemy: `https://base-mainnet.g.alchemy.com/v2/${CANARY_A}`,
        headers: { Authorization: CANARY_E, 'x-api-key': CANARY_C, accept: 'json' },
        callback: `https://example.com/hook?apiKey=${CANARY_C}&page=2`,
        nested: [{ cookie: 'sid=abc' }],
      },
      `fetch ${url} with ${CANARY_D}`,
    );
    log.error(new Error(`failed ${url}`));
    log.child({ target: url }).info('child');

    const output = lines.join('');
    for (const secret of [CANARY_A, CANARY_B, CANARY_E, CANARY_C, CANARY_D, 'sid=abc', 'eyJhbGci']) {
      expect(output).not.toContain(secret);
    }
    const first = JSON.parse(lines[0] as string);
    expect(first).toMatchObject({ service: 'api', env: 'local', time: 1_700_000_000_000 });
    expect(first.headers.accept).toBe('json');
    expect(first.callback).toContain('page=2');
  });
});

describe('logger fields without listed secrets', () => {
  it('redacts setBindings and token-like names, and ignores a custom toJSON', () => {
    const { lines, destination } = capture();
    const log = createLogger({ service: 's', role: 'r', version: '1', env: 'local', destination });
    log.setBindings({ authorization: CANARY_E });
    log.info({
      accessToken: CANARY_A,
      nested: { refresh_token: CANARY_B, dbPassword: CANARY_C },
      payload: {
        ok: 1,
        password: CANARY_D,
        toJSON() {
          return { value: this.password };
        },
      },
    });
    const output = lines.join('');
    for (const canary of [CANARY_A, CANARY_B, CANARY_C, CANARY_D, CANARY_E]) expect(output).not.toContain(canary);
    expect(JSON.parse(lines[0] as string).payload).toEqual({ ok: 1, password: '[redacted]' });
  });
});

describe('redactText', () => {
  it('keeps text without secrets unchanged', () => {
    expect(redactText('GET /v1/pools?chain=base 200')).toBe('GET /v1/pools?chain=base 200');
  });
});
