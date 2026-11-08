/** A wallet the vendor holds for a user. */
export type VendorWallet = {
  readonly id: string;
  readonly family: 'evm' | 'solana';
  readonly address: string;
  /** Set only from vendor evidence of creation/import, never from the enrollment request. */
  readonly origin?: 'created' | 'imported';
};

/** What registering a wallet is checked against: the wallets the vendor itself says belong to a user. */
export type WalletDirectory = {
  readonly listUserWallets: (privyUserId: string) => Promise<readonly VendorWallet[]>;
};
