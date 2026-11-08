import type { EvmChainId } from '@invictus/core';
import type { Address } from 'viem';

/** A contract a protocol's variant is read from on one chain. A deployment changes only through review. */
export type Deployment<Variant extends string, Role extends string> = Readonly<{
  chain: EvmChainId;
  variant: Variant;
  role: Role;
  address: Address;
  /**
   * Where the address was read; every address here also has verified source on Sourcify, except the Ramses v3
   * factory on HyperEVM, for which Sourcify verification is not guaranteed.
   */
  source: string;
}>;
