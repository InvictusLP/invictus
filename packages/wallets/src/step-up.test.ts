import { generateKeyPair, getAddressFromPublicKey, signBytes } from '@solana/kit';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { verifyStepUpSignature } from './step-up.ts';

const message = 'INVICTUS step-up\naction: export-key\nnonce: 00ff';
const account = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const other = privateKeyToAccount(`0x${'22'.repeat(32)}`);

async function solana(text: string) {
  const pair = await generateKeyPair();
  const signature = await signBytes(pair.privateKey, new TextEncoder().encode(text));
  return {
    address: await getAddressFromPublicKey(pair.publicKey),
    signature: Buffer.from(signature).toString('base64'),
  };
}

describe('verifyStepUpSignature', () => {
  it('accepts an EVM wallet’s personal-message signature of the text, whatever the case of its address', async () => {
    const signature = await account.signMessage({ message });
    expect(await verifyStepUpSignature('evm', account.address, message, signature)).toBe(true);
    expect(await verifyStepUpSignature('evm', account.address.toLowerCase(), message, signature)).toBe(true);
  });

  it('refuses another wallet’s signature, another text, and anything that is not a signature', async () => {
    const signature = await account.signMessage({ message });
    expect(await verifyStepUpSignature('evm', other.address, message, signature)).toBe(false);
    expect(await verifyStepUpSignature('evm', account.address, `${message}1`, signature)).toBe(false);
    expect(await verifyStepUpSignature('evm', account.address, message, signature.slice(0, -2))).toBe(false);
    expect(await verifyStepUpSignature('evm', account.address, message, 'nope')).toBe(false);
    expect(await verifyStepUpSignature('evm', '0x12', message, signature)).toBe(false);
  });

  it('accepts a Solana wallet’s signature of the text bytes and refuses the same failures', async () => {
    const { address, signature } = await solana(message);
    expect(await verifyStepUpSignature('solana', address, message, signature)).toBe(true);
    expect(await verifyStepUpSignature('solana', address, `${message}1`, signature)).toBe(false);
    expect(await verifyStepUpSignature('solana', (await solana(message)).address, message, signature)).toBe(false);
    expect(await verifyStepUpSignature('solana', address, message, signature.slice(4))).toBe(false);
    expect(await verifyStepUpSignature('solana', 'not-an-address', message, signature)).toBe(false);
  });
});
