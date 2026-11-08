import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Risk disclosure' };

export default function RiskPage() {
  return (
    <>
      <h1>Risk disclosure</h1>
      <p>Using blockchain protocols can result in the loss of all funds committed. Returns are not guaranteed.</p>
      <h2>Liquidity and market risk</h2>
      <p>
        Token prices can change sharply. A liquidity position can lose value relative to holding its assets, move
        outside its earning range or become difficult to exit. Displayed yields and rewards are estimates and can change
        or stop. Slippage and price movement can change the outcome of a swap.
      </p>
      <h2>Protocol and asset risk</h2>
      <p>
        Smart contracts, bridges, oracles and token contracts can contain defects or be exploited. Administrators may
        change a protocol or restrict a token. Stablecoins can lose their peg. A simulation cannot guarantee that a
        transaction is safe or will succeed when included onchain.
      </p>
      <h2>Network and wallet risk</h2>
      <p>
        Network congestion, outages and reorganizations can delay or reverse confirmations. Transactions may fail while
        still costing fees. Lost keys, compromised wallets and unsafe spending approvals can cause permanent loss.
        Automation can execute within the permissions you grant without another confirmation for each action.
      </p>
      <p>Only commit funds whose loss you can bear. Review each transaction and the permissions you grant.</p>
    </>
  );
}
