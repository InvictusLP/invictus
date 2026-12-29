import { writeFileSync } from 'node:fs';
import { walletHoldings } from '../../src/jobs/wallet-backfill/holdings.ts';
import { ledgerMoves } from '../../src/jobs/wallet-backfill/ledger.ts';

const me = '0x' + '04'.repeat(20);
const zero = '0x' + '00'.repeat(20);
const other = '0x' + '05'.repeat(20);
const big = 1n << 160n;
const log = (block, event, details) => ({
  block: BigInt(block),
  logIndex: 0,
  txHash: `0x${block.toString(16).padStart(64, '0')}`,
  tokenId: 1n,
  event,
  ...details,
});
const transfer = (b, from, to) => log(b, 'Transfer', { from, to });
const amounts = (b, event, amount0, amount1) => log(b, event, { amount0, amount1 });
const logs = [
  transfer(1, zero, me),
  amounts(2, 'IncreaseLiquidity', big, 50n),
  amounts(3, 'DecreaseLiquidity', 40n, 0n),
  amounts(4, 'Collect', 20n, 2n),
  amounts(5, 'Collect', 25n, 0n),
  transfer(6, me, other),
  amounts(7, 'Collect', 10n, 0n),
  transfer(8, other, me),
  amounts(9, 'IncreaseLiquidity', 1n, 0n),
];
const expected = walletHoldings(logs, me).map((h) => ({
  from: h.from.block,
  to: h.to?.block ?? null,
  moves: ledgerMoves(h.events, h.openedHere).map(({ kind, amount, token, block }) => ({ kind, amount, token, block })),
}));
writeFileSync(
  new URL('fixtures/wallet.json', import.meta.url),
  JSON.stringify({ me, logs, expected }, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
);
