import { defineProtocol } from '../../engine/define.ts';
import { slipstreamVariant } from './slipstream.ts';
import { v2Variant } from './v2.ts';

export const aerodrome = defineProtocol({
  name: 'aerodrome',
  variants: { v2: v2Variant, slipstream: slipstreamVariant },
});
