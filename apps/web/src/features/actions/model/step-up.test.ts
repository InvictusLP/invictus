import { describe, expect, it } from 'vitest';
import { challengeProblem } from './step-up';

const send = { action: 'send', operationId: 'op-12345678' } as const;
const importing = { action: 'import-wallet', privyWalletId: 'pw-1' } as const;
const ours = 'INVICTUS step-up\naction: send\noperation: op-12345678\nnonce: n-1';

describe('a step-up challenge', () => {
  it("is signed when it is INVICTUS's own, for the action and operation asked", () => {
    expect(challengeProblem(ours, send)).toBeNull();
    expect(challengeProblem('INVICTUS step-up\naction: export-key\nnonce: n-2', { action: 'export-key' })).toBeNull();
    expect(challengeProblem('INVICTUS step-up\naction: import-wallet\nwallet: pw-1\nnonce: n-3', importing)).toBeNull();
  });

  it('is refused for an import when it names another wallet or none, or names one when none was asked', () => {
    const text = 'INVICTUS step-up\naction: import-wallet\nwallet: pw-1\nnonce: n-3';
    expect(challengeProblem(text.replace('pw-1', 'pw-2'), importing)).toContain('another wallet');
    expect(challengeProblem(text.replace('wallet: pw-1\n', ''), importing)).toContain('another wallet');
    expect(challengeProblem(text, { action: 'import-wallet', privyWalletId: 'pw-9' })).toContain('another wallet');
    expect(
      challengeProblem('INVICTUS step-up\naction: export-key\nwallet: pw-1\nnonce: n', { action: 'export-key' }),
    ).toContain('another wallet');
  });

  it('is refused when it is another text, action or operation, has no nonce, or holds more', () => {
    expect(challengeProblem('Sign in to evil.example', send)).toContain('not one of INVICTUS');
    expect(challengeProblem(ours.replace('action: send', 'action: export-key'), send)).toContain('another action');
    expect(challengeProblem(ours.replace('op-12345678', 'op-87654321'), send)).toContain('another operation');
    expect(challengeProblem('INVICTUS step-up\naction: export-key\nnonce: n', send)).toContain('another action');
    expect(challengeProblem(ours.replace('\nnonce: n-1', ''), send)).toContain('no nonce');
    expect(challengeProblem(`${ours}\nuri: https://evil.example`, send)).toContain('more than');
    expect(challengeProblem(`${ours}\nnonce: twice`, send)).toContain('more than');
  });
});
