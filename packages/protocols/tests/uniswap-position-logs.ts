import logs from './fixtures/uniswap-position-logs.json' with { type: 'json' };
import type { RecordedLog } from './uniswap-logs.ts';

/** Real position manager logs of Uniswap v3 on Robinhood, with the arguments read by hand from their words. */
export const uniswapPositionLogs = logs as readonly RecordedLog[];
