import { describe, expect, it } from 'vitest';
import { createLogger, redactText } from '../src/index.ts';

const KEY = 'k9f3a7c1d2b84e6f9a0b1c2d3e4f5a6b';
const PASSWORD = 'p4ssw0rd-hunter2';
const BEARER = 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig';
const API_KEY = 'ak_live_0123456789abcdef';
const ENV_SECRET = 'telegram-bot-secret-value';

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
      secrets: [ENV_SECRET],
      destination,
      clock: { now: () => 1_700_000_000_000 },
    });
    const url = `https://user:${PASSWORD}@lb.drpc.org/ogrpc?network=base&dkey=${KEY}`;
    log.info(
      {
        url,
        alchemy: `https://base-mainnet.g.alchemy.com/v2/${KEY}`,
        headers: { Authorization: BEARER, 'x-api-key': API_KEY, accept: 'json' },
        callback: `https://example.com/hook?apiKey=${API_KEY}&page=2`,
        nested: [{ cookie: 'sid=abc' }],
      },
      `fetch ${url} with ${ENV_SECRET}`,
    );
    log.error(new Error(`failed ${url}`));
    log.child({ target: url }).info('child');

    const output = lines.join('');
    for (const secret of [KEY, PASSWORD, BEARER, API_KEY, ENV_SECRET, 'sid=abc', 'eyJhbGci']) {
      expect(output).not.toContain(secret);
    }
    const first = JSON.parse(lines[0] as string);
    expect(first).toMatchObject({ service: 'api', env: 'local', time: 1_700_000_000_000 });
    expect(first.headers.accept).toBe('json');
    expect(first.callback).toContain('page=2');
  });
});

describe('redactText', () => {
  it('keeps text without secrets unchanged', () => {
    expect(redactText('GET /v1/pools?chain=base 200')).toBe('GET /v1/pools?chain=base 200');
  });
});
