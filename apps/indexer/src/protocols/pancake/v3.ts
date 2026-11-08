import { pancake } from '@invictus/protocols';
import { tickV3Variant } from '../tick/v3.ts';

export const v3Variant = tickV3Variant({
  variant: 'v3',
  poolKey: 'fee',
  ...pancake.v3,
  deployments: pancake.deployments,
});
