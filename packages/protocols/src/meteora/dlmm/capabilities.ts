/**
 * What a DLMM position can hold. `hardMaxBins` is the program's `POSITION_MAX_LENGTH` (1,400), a constant of the
 * recorded IDL (`idl/sources.json`): a position account is created at 70 bins and resized up to it, never past it.
 */
export const dlmmCapabilities = { hardMaxBins: 1400 } as const;

export type BinRangeFailure = 'not-a-range' | 'too-many-bins';

export type BinRangeResult = Readonly<{ ok: true; bins: number }> | Readonly<{ ok: false; reason: BinRangeFailure }>;

/** Whether the bins `lowerBinId` to `upperBinId`, both included, fit in one position: the action stops where they do not. */
export function checkBinRange(lowerBinId: number, upperBinId: number): BinRangeResult {
  if (!Number.isSafeInteger(lowerBinId) || !Number.isSafeInteger(upperBinId) || lowerBinId > upperBinId)
    return { ok: false, reason: 'not-a-range' };
  const bins = upperBinId - lowerBinId + 1;
  return bins > dlmmCapabilities.hardMaxBins ? { ok: false, reason: 'too-many-bins' } : { ok: true, bins };
}
