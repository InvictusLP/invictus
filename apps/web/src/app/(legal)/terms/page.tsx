import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Terms of use' };

export default function TermsPage() {
  return (
    <>
      <h1>Terms of use</h1>
      <p>
        INVICTUS provides tools to discover liquidity pools and manage blockchain positions. You choose whether to use a
        protocol and whether to authorize a transaction. INVICTUS does not hold your private keys.
      </p>
      <h2>Your transactions</h2>
      <p>
        Review the network, assets, amounts, fees and permissions before confirming. A confirmed blockchain transaction
        may be irreversible. You are responsible for protecting your wallet and reviewing any automation policy before
        authorizing a signer to act within it.
      </p>
      <h2>Information and availability</h2>
      <p>
        Pool data, prices and estimates may be delayed, incomplete or unavailable. They are not a promise of returns or
        investment advice. Protocols, networks and the application may be interrupted or change. Make your own
        assessment before committing funds, and use the service only where your use is lawful.
      </p>
      <h2>Consent</h2>
      <p>
        Accepting records your agreement to these terms for the text version requested by the application. If you do not
        agree, do not accept or continue into the terminal. Read the risk disclosure before using a position or swap
        tool.
      </p>
    </>
  );
}
