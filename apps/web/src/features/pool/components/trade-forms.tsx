'use client';

import dynamic from 'next/dynamic';
import { LoadingSpinner } from '@/components/ui/loading-spinner';

const loading = () => <LoadingSpinner label="Loading form" />;
export const loadDeposit = () => import('./trade-panel');
export const loadSwap = () => import('./swap-panel');
export const loadLimit = () => import('./limit-panel');
export const loadAdd = () => import('./add-liquidity');
export const TradePanel = dynamic(() => loadDeposit().then((m) => m.TradePanel), { loading });
export const SwapPanel = dynamic(() => loadSwap().then((m) => m.SwapPanel), { loading });
export const LimitPanel = dynamic(() => loadLimit().then((m) => m.LimitPanel), { loading });
export const AddLiquidityDialog = dynamic(() => loadAdd().then((m) => m.AddLiquidityDialog), { loading });
