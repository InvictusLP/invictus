import { formatAge } from '@/lib/format';
import type { AnyMeasured } from '@/lib/measured';
import { DataValue } from './data-value';
import { Roll } from './roll';

type MeasuredValueProps<T> = {
  value: AnyMeasured<T>;
  /** Display text for the value, or null when it cannot be written. */
  format: (value: T) => string | null;
  /** The time of the answer the value came in, in seconds: a stale value's age is counted from it. */
  asOf: number;
  /** The exact value as text, when the digits of the figure should roll as it changes. */
  rollOn?: string | null;
};

/** A value of the API in the state it arrived in. A value that is missing is never written as a number. */
export function MeasuredValue<T>({ value, format, asOf, rollOn }: MeasuredValueProps<T>) {
  switch (value.status) {
    case 'unknown':
      return <DataValue state="unknown" />;
    case 'unavailable':
      return <DataValue state="unavailable" reason={value.reason} />;
    case 'disputed': {
      const [first, second] = value.values.map(({ value: each, source }) => `${format(each) ?? '?'} (${source})`);
      return <DataValue state="disputed" values={[first ?? '', second ?? '']} />;
    }
  }
  const text = format(value.value);
  if (text === null) return <DataValue state="unavailable" reason="The value could not be read." />;
  switch (value.status) {
    case 'stale':
      return (
        <DataValue state="stale" age={formatAge(asOf - value.observedAt)}>
          {text}
        </DataValue>
      );
    case 'provisional':
      return (
        <DataValue state="provisional" source={value.source}>
          {text}
        </DataValue>
      );
    default:
      return <DataValue state="fresh">{rollOn === undefined ? text : <Roll text={text} amount={rollOn} />}</DataValue>;
  }
}
