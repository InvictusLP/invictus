import { defineProtocol } from '../../engine/define.ts';
import { v2Variant } from './v2.ts';
import { v3Variant } from './v3.ts';
import { v4Variant } from './v4.ts';

export const uniswap = defineProtocol({ name: 'uniswap', variants: { v2: v2Variant, v3: v3Variant, v4: v4Variant } });
