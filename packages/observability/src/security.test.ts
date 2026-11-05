import { describe, expect, it } from 'vitest';
import { createLogger, logSecurityEvent, userOf } from './index.ts';

const SECRETS = [
  'eyJhbGciOiJIUzI1NiJ9.payload.sig',
  '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318',
  'canary_key_0123456789abcdef',
  'sessiontokenvalue1234567890',
];

const capture = () => {
  const lines: string[] = [];
  const log = createLogger({
    service: 'api',
    role: 'api',
    version: '1',
    env: 'local',
    secrets: SECRETS,
    destination: { write: (line: string) => void lines.push(line) },
    clock: { now: () => 1_700_000_000_000 },
  });
  return { lines, log };
};

describe('logSecurityEvent', () => {
  it('writes the event, its outcome and its allowed fields under one message', () => {
    const { lines, log } = capture();
    const user = userOf('principal-1', 'key');
    logSecurityEvent(log, 'confirm_refused', {
      outcome: 'refused',
      reason: 'stale_review',
      operationId: 'confirmOperation',
      user,
    });
    const line = JSON.parse(lines[0] as string);
    expect(line).toMatchObject({
      msg: 'security.confirm_refused',
      event: 'confirm_refused',
      outcome: 'refused',
      reason: 'stale_review',
      operationId: 'confirmOperation',
      user,
    });
  });

  it('drops a field that is not of the shape its name allows, so a secret put in one never reaches the line', () => {
    const { lines, log } = capture();
    for (const secret of SECRETS)
      logSecurityEvent(log, 'sign_in', {
        outcome: 'failed',
        reason: secret,
        method: `passkey ${secret}`,
        operationId: secret,
        user: secret,
        directive: secret,
        blockedOrigin: `https://x.test/?token=${secret}`,
        documentPath: `/a?token=${secret}`,
      });
    const output = lines.join('');
    for (const secret of SECRETS) expect(output).not.toContain(secret);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ event: 'sign_in', outcome: 'failed' });
    expect(Object.keys(JSON.parse(lines[0] as string))).not.toContain('reason');
  });

  it('keeps the origin and the path of a violation, and no query', () => {
    const { lines, log } = capture();
    logSecurityEvent(log, 'csp_violation', {
      outcome: 'refused',
      directive: 'script-src',
      blockedOrigin: 'https://evil.test',
      documentPath: '/pools/ethereum/0xabc',
    });
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      directive: 'script-src',
      blockedOrigin: 'https://evil.test',
      documentPath: '/pools/ethereum/0xabc',
    });
  });
});
