import { describe, expect, it } from 'vitest';
import { recipientProblem } from './recipient';

describe('the wallet form recipient', () => {
  const sender = '0x' + 'a'.repeat(40);
  it('still rejects a burn address, self transfer and incorrect EVM checksum', () => {
    expect(recipientProblem('0x' + '0'.repeat(40), 'evm', sender)).toContain('zero address');
    expect(recipientProblem(sender, 'evm', sender)).toContain('sending from');
    expect(recipientProblem('0xaB' + 'c'.repeat(38), 'evm', sender)).toContain('checksum');
  });
  it('rejects the system address and a recipient from a different family', () => {
    expect(recipientProblem('1'.repeat(32), 'solana', sender)).toContain('system address');
    expect(recipientProblem(sender, 'solana', '1'.repeat(32))).toContain('EVM address');
  });
});
