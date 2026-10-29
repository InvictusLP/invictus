import { describe, expect, it } from 'vitest';
import { challengeProblem } from './step-up';

const send = { action: 'send', operationId: 'op-12345678' } as const;
const ours = 'INVICTUS step-up\naction: send\noperation: op-12345678\nnonce: n-1';

describe('a step-up challenge', () => {
  it("is signed when it is INVICTUS's own, for the action and operation asked", () => {
    expect(challengeProblem(ours, send)).toBeNull();
    expect(challengeProblem('INVICTUS step-up\naction: export-key\nnonce: n-2', { action: 'export-key' })).toBeNull();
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
