/** Provider tiers, best first. A call reaches a lower tier only after the tiers above it failed or are open. */
export const tiers = ['primary', 'secondary', 'free', 'official'] as const;
export type Tier = (typeof tiers)[number];

/** What an endpoint is asked: each class has its own breaker, and an endpoint serves only the classes it passed. */
export const methodClasses = ['head', 'state', 'logs', 'simulate', 'send'] as const;
export type MethodClass = (typeof methodClasses)[number];
