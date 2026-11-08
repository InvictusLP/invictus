import { describe, expect, it } from 'vitest';
import { createLogger, redactText } from './index.ts';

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

describe('composite secrets', () => {
  it('removes the entire registered URL from messages, errors and bindings', () => {
    const secret = 'https://user:password@example.com/private-value';
    const { lines, destination } = capture();
    const log = createLogger({ service: 's', role: 'r', version: '1', env: 'local', secrets: [secret], destination });
    log.info({ target: secret }, `fetch ${secret}`);
    log.error(new Error(`failed ${secret}`, { cause: new Error(secret) }));
    log.child({ target: secret }).child({ nested: secret }).info('child');
    log.setBindings({ target: secret });
    log.info('bound');
    expect(lines).toHaveLength(4);
    expect(lines.join('')).not.toContain('private-value');
    expect(JSON.parse(lines[0] as string)).toMatchObject({ target: '[redacted]', msg: 'fetch [redacted]' });
  });
});

describe('redactText', () => {
  it('matches composite URLs before each heuristic can modify them', () => {
    for (const secret of [
      'https://user:password@example.com/private-value',
      'https://example.com/v2/0123456789abcdef/private-value',
      'https://example.com/?token=credential&custom=private-value',
    ]) {
      expect(redactText(`fetch ${secret} again ${secret}`, [secret])).toBe('fetch [redacted] again [redacted]');
    }
  });

  it('preserves heuristic coverage when a listed secret is only part of a credential', () => {
    expect(redactText('https://example.com/v2/0123456789abcdef0123456789', ['0123'])).toBe(
      'https://example.com/v2/[redacted]',
    );
    expect(redactText('https://example.com/?token=', [])).toBe('https://example.com/?token=[redacted]');
  });

  it('covers contained, crossing and self-overlapping matches in either secret order', () => {
    for (const secrets of [
      ['abc', 'bcdef'],
      ['bcdef', 'abc'],
      ['abc', 'abcdef'],
      ['abcdef', 'abc'],
    ]) {
      expect(redactText('!abcdef!', secrets)).toBe('![redacted]!');
    }
    expect(redactText('!ababa!', ['', 'aba', 'aba'])).toBe('![redacted]!');
    expect(redactText('a.b $&', ['a.b', '$&'])).toBe('[redacted] [redacted]');
  });

  it('agrees with a character coverage oracle for short binary strings', () => {
    const words = ['a', 'b'];
    for (let length = 2; length <= 5; length++) {
      words.push(...words.filter((word) => word.length === length - 1).flatMap((word) => [`${word}a`, `${word}b`]));
    }
    for (const text of words) {
      for (const first of words.filter((word) => word.length <= 2)) {
        for (const second of words.filter((word) => word.length <= 2)) {
          const secrets = [first, second];
          const covered = Array.from(text, (_, index) =>
            secrets.some((secret) =>
              Array.from(text, (_, start) => start).some(
                (start) => text.startsWith(secret, start) && start <= index && index < start + secret.length,
              ),
            ),
          );
          let expected = '';
          for (let index = 0; index < text.length; index++) {
            if (!covered[index]) expected += text[index];
            else if (!covered[index - 1]) expected += '[redacted]';
          }
          expect(redactText(text, secrets)).toBe(expected);
        }
      }
    }
  });

  it('keeps text without secrets unchanged', () => {
    expect(redactText('GET /v1/pools?chain=base 200')).toBe('GET /v1/pools?chain=base 200');
  });
});
