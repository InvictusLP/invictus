import { type Settings, settingsSchema } from '@invictus/contracts';
import { compareRatios, parseRatio } from '@invictus/core';
import type { PrivateClient } from '../../auth/db.ts';
import { handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import type { ApiSettings } from '../../settings.ts';

type Preferences = ApiSettings['api.preferences'];
type Stored = { data: Record<string, unknown>; revision: string };

/** Bumped when a stored field changes meaning; the row carries the version it was written under. */
const SCHEMA_VERSION = 1;
const ME = "nullif(current_setting('app.principal_id', true), '')::uuid";

/** The caller's own row, locked: a change reads and writes it in one transaction. */
const read = async (client: PrivateClient, lock: boolean): Promise<Stored | undefined> =>
  (
    await client.query<Stored>(
      `SELECT data, revision::text AS revision FROM settings.preferences WHERE principal_id = ${ME}${lock ? ' FOR UPDATE' : ''}`,
    )
  ).rows[0];

/** The defaults with what the user changed on top; a stored value that no longer fits is a fault, never repaired. */
const effective = (defaults: Preferences['defaults'], data: Record<string, unknown>): Settings =>
  settingsSchema.parse({ ...defaults, ...data });

const document = (preferences: Preferences, stored: Stored | undefined, nowSeconds: number): Output<'getSettings'> => ({
  settings: effective(preferences.defaults, stored?.data ?? {}),
  defaults: preferences.defaults,
  bounds: preferences.bounds,
  revision: Number(stored?.revision ?? 0),
  asOf: nowSeconds,
});

/** The account's settings with defaults filled in, their bounds and the revision a change must be made on. */
export const getSettings = handler('getSettings', ({ settings, clock }, _input, call) =>
  call.db(call.principal(), async (client) =>
    document(settings()['api.preferences'], await read(client, false), Math.floor(clock.now() / 1000)),
  ),
);

/** Check changed effective values against options or decimal ranges; special values are not numbers. */
const outOfBounds = ({ defaults, bounds }: Preferences, changes: Record<string, unknown>): string[] =>
  Object.entries(changes).flatMap(([field, changed]) => {
    const value = changed === null ? defaults[field as keyof Settings] : changed;
    const effectiveValue = field === 'maxGasUsd' && value === 'off' ? null : value;
    const bound = bounds[field];
    if (bound && 'options' in bound) return bound.options.includes(String(effectiveValue)) ? [] : [field];
    if (
      typeof value !== 'string' ||
      value === 'auto' ||
      (field === 'maxGasUsd' && value === 'off') ||
      !bound ||
      !('min' in bound)
    )
      return [];
    const ratio = parseRatio(value);
    return compareRatios(ratio, parseRatio(bound.min)) < 0 || compareRatios(ratio, parseRatio(bound.max)) > 0
      ? [field]
      : [];
  });

/**
 * Changes some settings on the revision the caller read: a stale one is 409 `stale_revision`, a value outside its bounds
 * is 400. `null` removes the field from the row, so it is the default again. The row keeps only what was changed.
 */
export const updateSettings = handler('updateSettings', ({ settings, clock }, { body }, call) => {
  const preferences = settings()['api.preferences'];
  const changes = body.changes as Record<string, unknown>;
  const bad = outOfBounds(preferences, changes);
  if (bad.length > 0) {
    throw new AppError(400, 'out_of_bounds', 'A setting is outside its bounds', {
      errors: bad.map((field) => ({ field: `body.changes.${field}`, code: 'out_of_bounds' })),
    });
  }
  return call.db(call.principal(), async (client) => {
    const current = await read(client, true);
    if (String(body.revision) !== (current?.revision ?? '0')) {
      throw new AppError(409, 'stale_revision', 'The settings changed since they were read');
    }
    const data = { ...current?.data };
    for (const [field, value] of Object.entries(changes)) {
      if (value === null) delete data[field];
      else if (value !== undefined) data[field] = field === 'maxGasUsd' && value === 'off' ? null : value;
    }
    effective(preferences.defaults, data); // the whole result must still be a valid set
    const written = current
      ? await client.query<{ revision: string }>(
          `UPDATE settings.preferences SET data = $1, schema_version = $2, revision = revision + 1, updated_at = now()
           WHERE principal_id = ${ME} RETURNING revision::text AS revision`,
          [data, SCHEMA_VERSION],
        )
      : await client.query<{ revision: string }>(
          `INSERT INTO settings.preferences (principal_id, data, schema_version, revision) VALUES (${ME}, $1, $2, 1)
           ON CONFLICT (principal_id) DO NOTHING RETURNING revision::text AS revision`,
          [data, SCHEMA_VERSION],
        );
    const revision = written.rows[0]?.revision;
    if (revision === undefined) throw new AppError(409, 'stale_revision', 'The settings changed since they were read');
    return document(preferences, { data, revision }, Math.floor(clock.now() / 1000));
  });
});
