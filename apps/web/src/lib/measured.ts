// Reading a measured value (ADR-0024): a value with the state it arrived in, never a placeholder zero. The contract's
// states are exact, stale, provisional, disputed and unavailable (`@invictus/contracts`).
import type { Measured as ContractMeasured } from '@invictus/contracts';

/** The web's old states, still sent by the routes that have not moved to the contract (`mocks/contract.test.ts`). */
type LegacyMeasured<T> =
  | { status: 'ok'; value: T; observedAt: number }
  | { status: 'stale'; value: T; observedAt: number }
  | { status: 'unavailable'; reason: string }
  | { status: 'unknown' };

/** A measured value in either shape, until every route answers the contract's. */
export type AnyMeasured<T> = ContractMeasured<T> | LegacyMeasured<T>;

type WithValue<M> = Extract<M, { value: unknown }>;
type Exact<M> = Extract<M, { status: 'exact' | 'ok' }>;

/** True when the value is current and from a trusted read. */
export const isExact = <M extends AnyMeasured<unknown>>(measured: M | null | undefined): measured is Exact<M> =>
  measured?.status === 'exact' || measured?.status === 'ok';

/**
 * True when there is a value to show: exact, stale or provisional, each shown with its state. A disputed value has
 * two values and no one of them is the value; an unavailable one has none.
 */
export const hasValue = <M extends AnyMeasured<unknown>>(measured: M | null | undefined): measured is WithValue<M> =>
  measured != null && 'value' in measured;

/** The value when it is exact, else null. */
export const exactValue = <T>(measured: AnyMeasured<T> | null | undefined): T | null =>
  isExact(measured) ? measured.value : null;

/** The value when there is one to show, else null. */
export const shownValue = <T>(measured: AnyMeasured<T> | null | undefined): T | null =>
  hasValue(measured) ? measured.value : null;

/**
 * A shown decimal as a number, for drawing and comparing on screen only (a chart, a bar, a sort); null when there is
 * no value. Never use it for an amount that is computed, sent or signed: those stay exact text or bigint.
 */
export const shownNumber = (measured: AnyMeasured<string> | null | undefined): number | null =>
  hasValue(measured) ? Number(measured.value) : null;
