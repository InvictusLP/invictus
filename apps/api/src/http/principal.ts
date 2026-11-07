import type { Ctx } from './bind.ts';

/** Who spends a marking budget: a signed-in caller by principal, anyone else by address. */
export const budgetPrincipal = ({ caller }: Ctx): string =>
  caller.kind === 'session' ? `user:${caller.principal}` : caller.kind === 'anon' ? `ip:${caller.ip}` : 'service';
