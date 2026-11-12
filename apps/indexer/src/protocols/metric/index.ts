import { defineProtocol } from '../../engine/define.ts';
import { ommVariant } from './omm.ts';

export const metric = defineProtocol({ name: 'metric', variants: { omm: ommVariant } });
