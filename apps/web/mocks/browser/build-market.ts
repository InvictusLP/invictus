import { BUILD_EPOCH, MOCK_SEED } from '../config.ts';
import { generatePools as market } from '../data/pools.ts';
export const generatePools = () => market(MOCK_SEED, BUILD_EPOCH);
