// The mock draws its amounts as numbers; the contract sends a token amount as base-unit integer text with the token's
// decimals (ADR-0024). Mock data only: a real amount is never a floating-point number.

/** A token amount drawn as a number, in the token's base units: whole digits, never exponent form. */
export const toBaseUnits = (tokens: number, decimals: number): string => {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  // Twelve significant digits survive the float; the rest of the places are zeros.
  const kept = Math.min(decimals, 12);
  const scaled = BigInt(Math.round(tokens * 10 ** kept));
  return (scaled * 10n ** BigInt(decimals - kept)).toString();
};
