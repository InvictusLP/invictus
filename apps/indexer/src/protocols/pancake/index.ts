import { defineProtocol } from '../../engine/define.ts';
import { v3Variant } from './v3.ts';

export const pancake = defineProtocol({ name: 'pancake', variants: { v3: v3Variant } });
