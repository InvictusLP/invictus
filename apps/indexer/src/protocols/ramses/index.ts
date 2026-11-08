import { defineProtocol } from '../../engine/define.ts';
import { dlmmVariant } from './dlmm.ts';
import { v2Variant } from './v2.ts';
import { v3Variant } from './v3.ts';

export const ramses = defineProtocol({ name: 'ramses', variants: { dlmm: dlmmVariant, v2: v2Variant, v3: v3Variant } });
