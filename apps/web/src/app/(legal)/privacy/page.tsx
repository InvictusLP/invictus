import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Privacy' };

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy</h1>
      <h2>Account information</h2>
      <p>
        INVICTUS uses your linked sign-in identities and wallet addresses to identify your account. The service stores
        account preferences, sessions and the versions of consent texts you accept to provide the terminal and its
        account features. Sign-in uses Privy; its interface processes the information you provide to sign in.
      </p>
      <h2>Blockchain activity</h2>
      <p>
        Wallet addresses and transactions on public blockchains are public. Linking a wallet to an account can associate
        that account with its public activity. Removing account information does not remove records from a blockchain.
      </p>
      <h2>Your choices</h2>
      <p>
        You can sign out and manage linked identities and preferences through your account settings. Personal account
        data is retained unless you request its erasure. Do not submit private keys or wallet recovery phrases to
        INVICTUS.
      </p>
    </>
  );
}
