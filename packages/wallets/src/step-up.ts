import {
  getPublicKeyFromAddress,
  isAddress,
  isSignatureBytes,
  address as solanaAddress,
  verifySignature,
} from '@solana/kit';
import { isAddress as isEvmAddress, isHex, verifyMessage } from 'viem';

const BASE64 = /^[A-Za-z0-9+/]{86}==$/;

/**
 * Whether `signature` is the wallet's signature of `message`. An EVM wallet signs it as a personal message (EIP-191,
 * the signature as 0x hex); a Solana wallet signs the message's UTF-8 bytes with its key (the 64-byte signature as
 * base64). Only a key's own signature passes: a contract wallet (EIP-1271) is not asked, and any input that is not one
 * of these forms is a failed check, never an error.
 */
export async function verifyStepUpSignature(
  family: 'evm' | 'solana',
  address: string,
  message: string,
  signature: string,
): Promise<boolean> {
  try {
    if (family === 'evm') {
      return (
        isEvmAddress(address, { strict: false }) &&
        isHex(signature) &&
        (await verifyMessage({ address, message, signature }))
      );
    }
    if (!isAddress(address) || !BASE64.test(signature)) return false;
    const bytes = new Uint8Array(Buffer.from(signature, 'base64'));
    return (
      isSignatureBytes(bytes) &&
      (await verifySignature(
        await getPublicKeyFromAddress(solanaAddress(address)),
        bytes,
        new TextEncoder().encode(message),
      ))
    );
  } catch {
    return false;
  }
}
