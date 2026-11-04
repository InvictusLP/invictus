import { createChainId } from '@invictus/core';
import { robinhood } from './src/chains/robinhood/index.ts';
import { defineConfig } from './src/engine/define.ts';
import { uniswap } from './src/protocols/uniswap/index.ts';

const robinhoodId = createChainId('eip155:4663');

// Chains and protocols join this list with their modules under `src/chains/` and `src/protocols/`.
export default defineConfig({
  chains: [robinhood],
  protocols: [uniswap],
  enabled: [
    { chain: robinhoodId, protocol: 'uniswap', variant: 'v3' },
    { chain: robinhoodId, protocol: 'uniswap', variant: 'v4' },
  ],
});
