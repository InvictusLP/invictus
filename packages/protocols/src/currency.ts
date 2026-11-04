/** A pool's currency: a token by its lower-case address, or the chain's native asset, which has no address. */
export type Currency = Readonly<{ kind: 'native' } | { kind: 'address'; value: string }>;
