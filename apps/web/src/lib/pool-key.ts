// One key per pool: the five parts of its link, the same in the query cache, an operation's subject and a route.
type Identity = {
  chain: string;
  protocol: string;
  variant: string;
  deployment: string;
  poolKey: { value: string };
};

/** The five parts of a pool's link, in order. */
export const poolPartsOf = (identity: Identity) => [
  identity.chain,
  identity.protocol,
  identity.variant,
  identity.deployment,
  identity.poolKey.value,
];

/** One key per pool: the five parts of its link. */
export const poolKeyOf = (identity: Identity) => poolPartsOf(identity).join('/');
