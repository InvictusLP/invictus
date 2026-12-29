import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
export async function compare({ worker, sql }) {
  const fixture = JSON.parse(readFileSync(new URL('fixtures/wallet.json', import.meta.url), 'utf8'));
  const wallet = fixture.me.slice(2);
  const logs = fixture.logs.map((e) => ({
    position_ref: '01',
    block: e.block,
    idx: e.logIndex,
    tx: e.txHash.slice(2),
    at_s: Number(e.block),
    event: e.event,
    sender: e.from?.slice(2),
    receiver: e.to?.slice(2),
    a0: e.amount0,
    a1: e.amount1,
  }));
  const { rows } = await worker.query(sql('ledger'), [JSON.stringify(logs), wallet]);
  assert.deepEqual(
    rows.map((h) => ({
      from: h.opened,
      to: h.closed,
      moves: h.moves.map(({ kind, amount, token, block }) => ({ kind, amount, token, block })),
    })),
    fixture.expected,
  );
  for (let i = 0; i < 2; i++) {
    for (const query of ['holdings', 'moves']) await worker.query(sql(query), [JSON.stringify(rows), wallet, 1, 1]);
  }
  assert.equal((await worker.query('SELECT count(*) FROM portfolio.holdings')).rows[0].count, '2');
  assert.equal((await worker.query('SELECT count(*) FROM portfolio.ledger')).rows[0].count, '6');
}
