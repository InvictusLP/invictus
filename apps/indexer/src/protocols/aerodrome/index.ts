import { defineProtocol } from '../../engine/define.ts';
import { slipstreamVariant } from './slipstream.ts';

export const aerodrome = defineProtocol({ name: 'aerodrome', variants: { slipstream: slipstreamVariant } });
