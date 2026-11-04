import type { FactoryRef } from '../define.ts';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * The child address a factory event names, lower-cased, or undefined when the argument is not an address. The
 * emitter of the event is a known factory, so the child needs no further proof.
 */
export function childAddress(ref: FactoryRef, args: Readonly<Record<string, unknown>>): string | undefined {
  const value = args[ref.parameter];
  return typeof value === 'string' && ADDRESS.test(value) ? value.toLowerCase() : undefined;
}
