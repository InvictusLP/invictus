/**
 * Rows as one JSON document for `jsonb_populate_recordset`: one bound parameter however many rows, so a batch is never
 * limited by the 65,535-parameter cap. Amounts travel as text, bytes as `\x` hex, so nothing passes through a float.
 */
export const toRecords = (rows: readonly object[]): string =>
  JSON.stringify(rows, function (this: Record<string, unknown>, key, value) {
    const raw = this[key];
    if (raw instanceof Uint8Array) return `\\x${Buffer.from(raw).toString('hex')}`;
    return typeof value === 'bigint' ? value.toString() : value;
  });
