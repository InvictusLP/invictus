/** Why a Solana account was refused: another owner, another account type, or a length the layout does not have. */
export type AccountDecodeError = Readonly<{
  reason: 'wrong-owner' | 'unknown-account' | 'malformed-data';
  message: string;
}>;
