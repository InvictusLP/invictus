import { defineProtocol } from '../../engine/define.ts';
import { infinityBinVariant } from './infinity-bin.ts';
import { infinityClVariant } from './infinity-cl.ts';
import { v3Variant } from './v3.ts';

export const pancake = defineProtocol({
  name: 'pancake',
  variants: { v3: v3Variant, 'infinity-cl': infinityClVariant, 'infinity-bin': infinityBinVariant },
});
