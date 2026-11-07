import { addressText, fromBase58 } from './address.ts';

export type Vm = 'evm' | 'svm';

/** A wallet by its stored vm and address bytes, as the wire names it: `evm:0x…` or `solana:base58`. */
export const walletRefOf = (vm: Vm, address: Buffer): string =>
  vm === 'evm' ? `evm:${addressText('eip155:1', address)}` : `solana:${addressText('solana:mainnet', address)}`;

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The vm and address bytes a wallet reference names, or undefined for an address its family does not allow. */
export function walletKeyOf(ref: string): { vm: Vm; address: Buffer } | undefined {
  const [family, text = ''] = ref.split(':');
  if (family === 'evm')
    return EVM_ADDRESS.test(text) ? { vm: 'evm', address: Buffer.from(text.slice(2), 'hex') } : undefined;
  const address = fromBase58(text);
  return address && { vm: 'svm', address };
}

export type WalletRow = {
  vm: Vm;
  address: Buffer;
  kind: string;
  label: string | null;
  privy_wallet_id: string | null;
};

const short = (text: string) => (text.length > 12 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text);

/** A stored wallet as the account shows it: an unnamed one by its shortened address. */
export function accountWalletOf(row: WalletRow) {
  const id = walletRefOf(row.vm, row.address);
  const address = id.slice(id.indexOf(':') + 1);
  const linked = row.kind === 'linked';
  return {
    id,
    family: row.vm === 'evm' ? ('evm' as const) : ('solana' as const),
    address,
    kind: linked ? ('linked' as const) : ('embedded' as const),
    name: row.label ?? short(address),
    privyWalletId: linked ? null : row.privy_wallet_id,
  };
}
