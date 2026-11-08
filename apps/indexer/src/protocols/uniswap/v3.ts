import { uniswap } from '@invictus/protocols';
import { tickV3Variant } from '../tick/v3.ts';

export const v3Variant = tickV3Variant({ ...uniswap.v3, deployments: uniswap.deployments });
