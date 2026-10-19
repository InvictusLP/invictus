/** A nominal type: a `T` that only the module that checks it can create. */
export type Brand<T, B extends string> = T & { readonly __brand: B };
