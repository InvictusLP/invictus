// Start with an empty migrated database. Only Rust writes the derived tables.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { createTestDatabase } from '@invictus/db/tests';

function binary(args, name) {
  const messages = execFileSync('cargo', [...args, '--locked', '--message-format=json-render-diagnostics'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 32 * 1024 * 1024,
  })
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const path = messages.find((m) => m.target?.name === name && m.executable)?.executable;
  if (!path) throw Error('Missing directory test executable');
  return path;
}

// Compare decimal text as integer multiples of 10^-18 with half-up rounding for APR.
const one = 10n ** 18n;
function units(reading) {
  assert.ok(['exact', 'stale'].includes(reading.status), JSON.stringify(reading));
  const [whole, fraction = ''] = reading.value.split('.');
  assert.match(fraction.slice(18), /^0*$/);
  return BigInt(whole) * one + BigInt(fraction.slice(0, 18).padEnd(18, '0'));
}
const archive = JSON.parse(
  readFileSync(new URL('../../../../packages/protocols/tests/fixtures/uniswap-v2-swaps.json', import.meta.url), 'utf8'),
);
function expected(rows) {
  const { reserve0, reserve1 } = rows.at(-1).after.args;
  const tvl = BigInt(reserve0) * 999n * 10n ** 9n + BigInt(reserve1) * 2200n;
  const volume =
    rows.reduce((sum, r) => sum + BigInt(r.swap.args.amount0In) + BigInt(r.swap.args.amount0Out), 0n) *
    999n *
    10n ** 9n;
  const input = rows.reduce(
    (sum, r) => sum + BigInt(r.swap.args.amount0In) * 999n * 10n ** 9n + BigInt(r.swap.args.amount1In) * 2200n,
    0n,
  );
  const fees = (input * 3n) / 1000n;
  return { tvl, volume, fees, apr: (fees * 36500n * one + tvl / 2n) / tvl };
}

export async function directory(cluster, worker) {
  const build = ['build', '-p', 'invictus-indexer', '--all-features', '--bin', 'invictus-indexer'];
  const indexer = binary(build, 'invictus-indexer');
  const tests = [
    'test',
    '-p',
    'invictus-indexer',
    '--all-features',
    '--no-run',
    '--test',
    'postgres',
    '--test',
    'discovery',
  ];
  const discovery = binary(tests, 'discovery');
  const evm = binary(tests, 'postgres');
  const api = binary(['build', '-p', 'invictus-api', '--features', 'public-runtime', '--example', 'parity'], 'parity');
  const db = await createTestDatabase(cluster);
  try {
    const url = new URL(db.url);
    const name = url.pathname.slice(1);
    assert.match(name, /^t_[0-9a-f]{32}$/);
    assert.ok(['localhost', '127.0.0.1'].includes(url.hostname));
    const pool = db.pool();
    const now = Math.floor(Date.now() / 1000);
    const env = { ...process.env, INDEXER_TEST_CONTAINER: db.url, DIRECTORY_NOW: String(now) };
    execFileSync(indexer, ['seed'], {
      env: { ...process.env, INVICTUS_ENV: 'local', DATABASE_URL: db.url },
      stdio: 'inherit',
    });
    const nonce = randomBytes(16).toString('hex');
    await pool.query(`CREATE ROLE directory_worker LOGIN IN ROLE worker PASSWORD '${nonce}';
      REVOKE UPDATE ON system.outbox FROM worker;
      UPDATE worker_job.control SET owner='rust';`);
    const run = (binary, test, step) =>
      execFileSync(binary, ['--ignored', '--exact', test], {
        env: { ...env, DIRECTORY_STEP: step },
        stdio: ['pipe', 'inherit', 'inherit'],
        timeout: 30000,
        input: JSON.stringify([name, Number(url.port), nonce, now]),
      });
    const project = () => run(worker, 'intake::market::oracle::tests::directory', 'prices');
    const windows = () => run(evm, 'directory', 'windows');
    run(discovery, 'discovery', 'solana');
    const started = performance.now();
    run(evm, 'directory', 'flush');
    project();
    // The historical rounds arrived after the trades. Advance both quote pages before checking fees.
    project();
    windows();
    project();
    console.log(
      'Directory replay through card commit (including test process startup) ms',
      performance.now() - started,
    );
    const versions = async () =>
      (
        await pool.query(`SELECT 'card' AS kind,pool_id,xmin::text AS version FROM market.pool_cards
        UNION ALL SELECT timeframe,pool_id,xmin::text FROM market.pool_windows
        UNION ALL SELECT 'price',token_id,xmin::text FROM asset.prices
        UNION ALL SELECT 'count',chain_no,xmin::text FROM market.directory_counts ORDER BY 1,2`)
      ).rows;
    const before = await versions();
    windows();
    project();
    assert.deepEqual(await versions(), before);
    const server = spawn(api, [], {
      env: { ...process.env, PARITY_DATABASE_URL: db.url, PARITY_WEB_ORIGIN: 'https://web.example.test' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      const lines = createInterface({ input: server.stdout });
      const [addr] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
      assert.match(addr, /^127\.0\.0\.1:\d+$/);
      const response = await new Promise((resolve, reject) => {
        const sent = request(
          {
            hostname: '127.0.0.1',
            port: Number(addr.split(':')[1]),
            path: '/v1/pools?timeframe=1d',
            signal: AbortSignal.timeout(5000),
          },
          resolve,
        );
        sent.on('error', reject);
        sent.end();
      });
      assert.equal(response.statusCode, 200);
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      const { items, total } = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(total, 5);
      const pool = items.find((row) => row.identity.poolKey.value.toLowerCase() === archive[0].pair.toLowerCase());
      assert.ok(pool);
      const facts = expected(archive.slice(-2));
      assert.equal(units(pool.priceUsd), 2200n * one);
      assert.equal(units(pool.tvlUsd), facts.tvl);
      assert.equal(units(pool.volumeUsd), facts.volume);
      assert.equal(units(pool.feesUsd), facts.fees);
      assert.equal(units(pool.feeAprPercent), facts.apr);
      const sol = items.find((row) => row.identity.chain === 'solana' && row.base.symbol === 'SOL');
      assert.ok(sol);
      assert.equal(units(sol.priceUsd), 120n * one);
      // One recorded slot cannot establish continuous coverage or prove vault balances.
      for (const figure of [sol.tvlUsd, sol.volumeUsd, sol.feeAprPercent]) assert.equal(figure.status, 'unavailable');
    } finally {
      if (server.exitCode === null) {
        const closed = once(server, 'exit');
        server.kill();
        await closed;
      }
    }
    // Correct the old quote without another swap. Only minutes covered by that round may change.
    const beforeCorrection = await pool.query(`SELECT m.starts_at,m.xmin::text AS version FROM market.swap_minutes m
      JOIN market.pools USING(pool_id) JOIN network.chains USING(chain_no)
      WHERE caip2='eip155:1' ORDER BY starts_at`);
    for (const rate of [998, 999]) {
      await pool.query(
        `UPDATE asset.usd_observations o SET price_usd=$1::numeric*1e-3
          FROM asset.tokens t JOIN network.chains n USING(chain_no)
          WHERE o.token_id=t.token_id AND t.symbol='USDC' AND n.caip2='eip155:1'`,
        [rate],
      );
      project();
      windows();
      project();
      const changed = await pool.query(`SELECT volume_1h_usd*1e18 AS volume FROM market.pool_cards
          JOIN network.chains USING(chain_no) WHERE caip2='eip155:1'`);
      assert.equal(
        BigInt(changed.rows[0].volume.split('.')[0]),
        (expected(archive.slice(-2)).volume * BigInt(rate)) / 999n,
      );
    }
    const afterCorrection = await pool.query(`SELECT m.starts_at,m.xmin::text AS version FROM market.swap_minutes m
      JOIN market.pools USING(pool_id) JOIN network.chains USING(chain_no)
      WHERE caip2='eip155:1' ORDER BY starts_at`);
    assert.deepEqual(beforeCorrection.rows.slice(0, 2), afterCorrection.rows.slice(0, 2));
    assert.notDeepEqual(beforeCorrection.rows.slice(2), afterCorrection.rows.slice(2));
    run(evm, 'directory', 'rewind');
    project();
    const rewound = await pool.query(`SELECT volume_1h_usd::text AS value FROM market.pool_cards c
      JOIN network.chains n USING(chain_no) WHERE n.caip2='eip155:1'`);
    assert.equal(units({ value: rewound.rows[0].value, status: 'exact' }), expected(archive.slice(-2, -1)).volume);
    // Exercise the continuous LISTEN path, including reorg corrections. Timing
    // includes the indexer subprocess and up to one 10ms sampling interval.
    const offline = { ...env, DIRECTORY_STEP: 'listen' };
    for (const key of Object.keys(offline)) if (key.startsWith('RPC_')) delete offline[key];
    const listener = spawn(
      worker,
      ['--ignored', '--exact', 'intake::market::oracle::tests::directory', '--nocapture'],
      { env: offline, stdio: ['pipe', 'pipe', 'inherit'] },
    );
    const closed = once(listener, 'exit');
    try {
      const lines = createInterface({ input: listener.stdout });
      listener.stdin.write(`${JSON.stringify([name, Number(url.port), nonce, now])}\n`);
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('Worker did not start')), 10000);
        lines.on('line', (line) => {
          if (line.includes('listening')) {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
      const samples = [];
      for (let j = 0; j < 20; j++) {
        const step = j % 2 === 0 ? 'flush' : 'rewind';
        const volume = expected(step === 'flush' ? archive.slice(-2) : archive.slice(-2, -1)).volume;
        const start = performance.now();
        run(evm, 'directory', step);
        let pass = performance.now();
        while (true) {
          const { rows } = await pool.query(
            `SELECT c.volume_1h_usd*1e18=$1::numeric AS matches FROM market.pool_cards c
             JOIN network.chains n USING(chain_no) WHERE n.caip2='eip155:1'`,
            [volume.toString()],
          );
          if (rows[0]?.matches) break;
          if (performance.now() - start > 5000) throw Error('Directory did not follow committed trades');
          // The indexer skips a pool the worker has locked and takes it on its next pass, so repeat that pass here.
          if (performance.now() - pass > 250) {
            windows();
            pass = performance.now();
          }
          await pause(10);
        }
        samples.push(performance.now() - start);
      }
      samples.sort((a, b) => a - b);
      console.log('Directory swap or rewind to card p95 ms (n=20, includes indexer startup)', samples[18]);
    } finally {
      listener.stdin.end();
      const kill = setTimeout(() => listener.kill(), 5000);
      try {
        assert.equal((await closed)[0], 0);
      } finally {
        clearTimeout(kill);
      }
    }
    run(evm, 'directory', 'remove');
    project();
    project();
    const remaining = await pool.query(`SELECT total,(facets->'protocols'->>'uniswap')::int AS removed
        FROM market.directory_counts WHERE tab='all' AND chain_no IS NULL`);
    assert.deepEqual(remaining.rows, [{ total: 4, removed: 0 }]);
  } finally {
    await db.drop();
  }
}
