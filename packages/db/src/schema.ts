import type { ColumnType, Generated } from 'kysely';

// Kysely types of the tables the queries touch, written to match the migrations; test/queries.test.ts compares the
// column names with the catalog. `bigint` and `numeric` columns are exact decimal text on the wire (the driver returns
// them as strings), so a caller converts to `bigint` at its edge and an amount is never a float.
type Exact = ColumnType<string, string | bigint, string | bigint>;
type Time = ColumnType<Date, Date | string, Date | string>;
// `Generated` does not unwrap a ColumnType, so a column with a default says so in its own alias.
type ExactGenerated = ColumnType<string, string | bigint | undefined, string | bigint>;
type TimeGenerated = ColumnType<Date, Date | string | undefined, Date | string>;
type Json = Record<string, unknown>;

export interface Checkpoints {
  chain_no: number;
  dataset: string;
  scope: Generated<string>;
  cursor_block: ExactGenerated;
  cursor_hash: Buffer | null;
  revision: ExactGenerated;
  updated_at: TimeGenerated;
}

export interface AuditWork {
  chain_no: number;
  vm: Generated<'evm'>;
  work_id: ColumnType<string, never, never>;
  kind: 'event' | 'destination' | 'emitter' | 'excluded' | 'backfill' | 'disputed';
  reason: string;
  from_block: Exact;
  to_block: Exact | null;
  block_hash: Buffer | null;
  log_index: Exact | null;
  tx_hash: Buffer | null;
  emitter: Buffer | null;
  pool_ref: Buffer | null;
  topic: Buffer | null;
  log_count: Exact | null;
  retry_at: Time | null;
  attempts: Generated<number>;
}

export interface Quarantine {
  chain_no: number;
  key: string;
  reason: string;
  raw: Json;
  first_seen_at: TimeGenerated;
  receipt_confirmed: Generated<boolean>;
}

export interface IndexerLease {
  kind: 'indexer' | 'refresh' | 'provider-refresh' | 'anti-entropy';
  scope: string;
  holder: string;
  expires_at: Time;
}

export interface Outbox {
  id: ExactGenerated;
  topic: string;
  key: string;
  payload: Json;
  /** W3C `traceparent` of the request that wrote the row. */
  trace: string | null;
  created_at: TimeGenerated;
  dispatched_at: Time | null;
}

export interface ProcessedEvents {
  consumer: string;
  event_id: Exact;
  processed_at: TimeGenerated;
}

export interface Swaps {
  chain_no: number;
  block_time: Time;
  block_hash: Buffer;
  tx_hash: Buffer;
  event_ordinal: number;
  block_number: Exact;
  tx_index: number;
  event_index: number;
  pool_id: Exact;
  amount0: Exact;
  amount1: Exact;
  sqrt_price: Exact | null;
  tick: number | null;
  liquidity: Exact | null;
  active_bin_id: number | null;
  reserve0: Exact | null;
  reserve1: Exact | null;
  fee_ppb: Exact | null;
  sender: Buffer | null;
  decoder_rev: number;
}

export interface PoolState {
  pool_id: Exact;
  block_number: Exact;
  block_time: Time;
  reserve0: Exact | null;
  reserve1: Exact | null;
  sqrt_price: Exact | null;
  tick: number | null;
  liquidity: Exact | null;
  active_bin_id: number | null;
  fee_ppb: Exact | null;
  extra: Generated<Json>;
  revision: ExactGenerated;
}

export interface PoolDepth {
  pool_id: Exact;
  grid: 'ticks' | 'bins';
  active_id: number | null;
  block_number: Exact;
  points: Json[];
  state: Generated<'exact' | 'unavailable'>;
  reason: string | null;
  revision: ExactGenerated;
}

export interface PoolDepthChanges {
  pool_id: Exact;
  chain_no: number;
  block_number: Exact;
  event_index: number;
  tick_lower: number;
  tick_upper: number;
  liquidity_delta: Exact;
}

export interface Candles {
  pool_id: Exact;
  resolution: string;
  bucket: Time;
  basis: 'swap' | 'provider';
  coverage: 'complete' | 'partial';
  open: Exact;
  high: Exact;
  low: Exact;
  close: Exact;
  volume0: Exact;
  volume1: Exact;
  volume_usd: Exact | null;
  token0_open_usd: Exact | null;
  token0_high_usd: Exact | null;
  token0_low_usd: Exact | null;
  token0_close_usd: Exact | null;
  token1_open_usd: Exact | null;
  token1_high_usd: Exact | null;
  token1_low_usd: Exact | null;
  token1_close_usd: Exact | null;
  usd_coverage: 'complete' | 'partial' | 'none';
  trades: number;
}

/** The higher timeframes also hold a provider's bars, which have no volume and no trade count. */
export interface CandlesHtf {
  pool_id: Exact;
  resolution: string;
  bucket: Time;
  basis: 'swap' | 'provider';
  coverage: 'complete' | 'partial';
  open: Exact;
  high: Exact;
  low: Exact;
  close: Exact;
  volume0: Exact | null; // null only on a provider bar
  volume1: Exact | null;
  volume_usd: Exact | null;
  token0_open_usd: Exact | null;
  token0_high_usd: Exact | null;
  token0_low_usd: Exact | null;
  token0_close_usd: Exact | null;
  token1_open_usd: Exact | null;
  token1_high_usd: Exact | null;
  token1_low_usd: Exact | null;
  token1_close_usd: Exact | null;
  usd_coverage: 'complete' | 'partial' | 'none';
  trades: number | null;
}

export interface Prices {
  token_id: Exact;
  price_usd: Exact | null;
  state: 'exact' | 'stale' | 'unavailable' | 'disputed';
  reason: string | null;
  routes: Json | null;
  total_supply: Exact | null;
  circulating_supply: Exact | null;
  review_id: Exact | null;
  supply_source: 'erc20_total_supply' | 'spl_mint_supply' | 'token2022_supply' | 'native_issuance' | null;
  crosscheck: Json | null;
  block_number: Exact | null;
  observed_at: Time;
  revision: ExactGenerated;
}

/** Live-cache cleanup the indexer owes a pool; a null block is a full rebuild. */
export interface PoolInvalidations {
  chain_no: number;
  pool_id: Exact;
  block_number: Exact | null;
}

export interface PoolReserves {
  pool_id: string;
  chain_no: number;
  block_number: string;
  event_index: number;
  block_time: Date;
  reserve0: string;
  reserve1: string;
}

export interface DB {
  'network.checkpoints': Checkpoints;
  'network.audit_work': AuditWork;
  'network.quarantine': Quarantine;
  'system.indexer_lease': IndexerLease;
  'system.outbox': Outbox;
  'system.processed_events': ProcessedEvents;
  'market.swaps': Swaps;
  'market.pool_invalidations': PoolInvalidations;
  'market.pool_reserves': PoolReserves;
  'market.pool_state': PoolState;
  'market.pool_depth': PoolDepth;
  'market.pool_depth_changes': PoolDepthChanges;
  'market.candles_ltf': Candles;
  'market.candles_htf': CandlesHtf;
  'asset.prices': Prices;
}
