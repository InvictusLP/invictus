import { createChainId } from '@invictus/core';
import { arc } from './src/chains/arc/index.ts';
import { base } from './src/chains/base/index.ts';
import { bsc } from './src/chains/bsc/index.ts';
import { ethereum } from './src/chains/ethereum/index.ts';
import { hyperevm } from './src/chains/hyperevm/index.ts';
import { robinhood } from './src/chains/robinhood/index.ts';
import { defineConfig } from './src/engine/define.ts';
import { aerodrome } from './src/protocols/aerodrome/index.ts';
import { metric } from './src/protocols/metric/index.ts';
import { pancake } from './src/protocols/pancake/index.ts';
import { ramses } from './src/protocols/ramses/index.ts';
import { uniswap } from './src/protocols/uniswap/index.ts';

// Chains and protocols join this list with their modules under `src/chains/` and `src/protocols/`.
const chains = {
  ethereum: createChainId('eip155:1'),
  bsc: createChainId('eip155:56'),
  base: createChainId('eip155:8453'),
  robinhood: createChainId('eip155:4663'),
  arc: createChainId('eip155:5042'),
  hyperevm: createChainId('eip155:999'),
};

export default defineConfig({
  chains: [ethereum, bsc, base, robinhood, arc, hyperevm],
  protocols: [uniswap, pancake, aerodrome, ramses, metric],
  enabled: [
    { chain: chains.ethereum, protocol: 'uniswap', variant: 'v2' },
    { chain: chains.ethereum, protocol: 'uniswap', variant: 'v3' },
    { chain: chains.ethereum, protocol: 'uniswap', variant: 'v4' },
    { chain: chains.bsc, protocol: 'uniswap', variant: 'v3' },
    { chain: chains.bsc, protocol: 'uniswap', variant: 'v4' },
    { chain: chains.base, protocol: 'uniswap', variant: 'v3' },
    { chain: chains.base, protocol: 'uniswap', variant: 'v4' },
    { chain: chains.robinhood, protocol: 'uniswap', variant: 'v3' },
    { chain: chains.robinhood, protocol: 'uniswap', variant: 'v4' },
    { chain: chains.arc, protocol: 'uniswap', variant: 'v3' },
    { chain: chains.arc, protocol: 'uniswap', variant: 'v4' },
    { chain: chains.hyperevm, protocol: 'uniswap', variant: 'v3' },
    { chain: chains.ethereum, protocol: 'pancake', variant: 'v3' },
    { chain: chains.bsc, protocol: 'pancake', variant: 'v3' },
    { chain: chains.base, protocol: 'pancake', variant: 'v3' },
    { chain: chains.base, protocol: 'aerodrome', variant: 'v2' },
    { chain: chains.base, protocol: 'aerodrome', variant: 'slipstream' },
    { chain: chains.bsc, protocol: 'pancake', variant: 'infinity-cl' },
    { chain: chains.base, protocol: 'pancake', variant: 'infinity-cl' },
    { chain: chains.robinhood, protocol: 'pancake', variant: 'infinity-cl' },
    { chain: chains.arc, protocol: 'pancake', variant: 'infinity-cl' },
    { chain: chains.bsc, protocol: 'pancake', variant: 'infinity-bin' },
    { chain: chains.robinhood, protocol: 'ramses', variant: 'v3' },
    { chain: chains.hyperevm, protocol: 'ramses', variant: 'v2' },
    { chain: chains.hyperevm, protocol: 'ramses', variant: 'v3' },
    { chain: chains.robinhood, protocol: 'ramses', variant: 'dlmm' },
    { chain: chains.ethereum, protocol: 'metric', variant: 'omm' },
    { chain: chains.bsc, protocol: 'metric', variant: 'omm' },
    { chain: chains.robinhood, protocol: 'metric', variant: 'omm' },
  ],
});
