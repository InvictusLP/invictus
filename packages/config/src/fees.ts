import { base58 } from '@scure/base';
import { getAddress } from 'viem';
import { EnvError } from './env.ts';

const NAMES = { evm: 'FEE_ADDRESS_EVM', solana: 'FEE_ADDRESS_SOLANA', payout: 'PAYOUT_ADDRESS_SOLANA' } as const;
const ZERO_EVM = '0x0000000000000000000000000000000000000000';

/** Where fees are paid and where reward claims are paid from; a missing address is `undefined`, never a default. */
export type FeeAddresses = Readonly<{ evm?: string; solana?: string; payout?: string }>;

/** An empty value (a compose file's `${VAR:-}`) is unset, like a missing variable. */
const unset = (value: string | undefined): string | undefined => (value === '' ? undefined : value);

/** An EVM address in its exact EIP-55 checksum form, and not the zero address. */
function validEvm(text: string): boolean {
  try {
    return text !== ZERO_EVM && getAddress(text) === text;
  } catch {
    return false;
  }
}

/** A Solana account: base58 text of 32 bytes that are not all zero. */
function validSolana(text: string): boolean {
  try {
    const bytes = base58.decode(text);
    return bytes.length === 32 && bytes.some((byte) => byte !== 0);
  } catch {
    return false;
  }
}

/**
 * The fee addresses of this environment, read once from `source`. Each is optional: a missing one keeps fees off for
 * its family, which is the state until the owner sets them. One that is set must be an EVM address in checksum form
 * or a 32-byte Solana account, and the payout wallet must differ from the Solana fee address so the two jobs stay
 * apart. Throws `EnvError` naming the variables, never their values.
 */
export function parseFeeAddresses(source: Readonly<Record<string, string | undefined>>): FeeAddresses {
  const evm = unset(source[NAMES.evm]);
  const solana = unset(source[NAMES.solana]);
  const payout = unset(source[NAMES.payout]);
  const failed: string[] = [];
  if (evm !== undefined && !validEvm(evm)) failed.push(NAMES.evm);
  if (solana !== undefined && !validSolana(solana)) failed.push(NAMES.solana);
  if (payout !== undefined && !validSolana(payout)) failed.push(NAMES.payout);
  if (failed.length === 0 && payout !== undefined && payout === solana) failed.push(NAMES.payout, NAMES.solana);
  if (failed.length > 0) throw new EnvError(failed, `Fee addresses invalid: ${failed.join(', ')}`);
  return {
    ...(evm === undefined ? {} : { evm }),
    ...(solana === undefined ? {} : { solana }),
    ...(payout === undefined ? {} : { payout }),
  };
}
