import { defineProtocol } from '../../engine/define.ts';
import { v3Variant } from './v3.ts';

export const ramses = defineProtocol({ name: 'ramses', variants: { v3: v3Variant } });
