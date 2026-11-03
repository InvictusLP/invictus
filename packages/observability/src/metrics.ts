import type { Histogram, Meter } from '@opentelemetry/api';

/** The one bucket set of every duration histogram, in milliseconds. */
export const DURATION_BUCKETS_MS: readonly number[] = [1, 2.5, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000];

export function durationHistogram(meter: Meter, name: string, description: string): Histogram {
  return meter.createHistogram(name, {
    description,
    unit: 'ms',
    advice: { explicitBucketBoundaries: [...DURATION_BUCKETS_MS] },
  });
}

/** For each label, the only values it may take. A value outside its list is a defect, not a new series. */
export type LabelEnums = Readonly<Record<string, readonly string[]>>;

export type Observation<L extends LabelEnums> = {
  readonly labels: { readonly [K in keyof L]: L[K][number] };
  readonly value: number;
};

export type GaugeDefinition<L extends LabelEnums> = {
  readonly name: string;
  readonly description: string;
  readonly unit: string;
  readonly labels: L;
};

/**
 * A gauge read by a callback when the exporter collects, with labels checked against their enums. A source that has no
 * figure yields no observation: a missing level is absent, never zero.
 */
export function registerGauge<const L extends LabelEnums>(
  meter: Meter,
  definition: GaugeDefinition<L>,
  read: () => Iterable<Observation<L>>,
): void {
  const { name, description, unit, labels } = definition;
  meter.createObservableGauge(name, { description, unit }).addCallback((result) => {
    for (const { labels: values, value } of read()) {
      for (const [label, allowed] of Object.entries(labels)) {
        const given = (values as Record<string, string>)[label];
        if (given === undefined || !allowed.includes(given)) {
          throw new TypeError(`metric ${name}: label ${label} has a value outside its enum`);
        }
      }
      if (Object.keys(values).length !== Object.keys(labels).length) {
        throw new TypeError(`metric ${name}: a label is not in its definition`);
      }
      result.observe(value, values);
    }
  });
}

/** A `pg.Pool`'s counters, as the pool exposes them. */
export type PoolCounts = { readonly totalCount: number; readonly idleCount: number; readonly waitingCount: number };

/** Connections in use and clients waiting for one. */
export function observePool(meter: Meter, pool: PoolCounts): void {
  registerGauge(
    meter,
    { name: 'invictus.pg.pool.in_use', description: 'Connections checked out', unit: '{connection}', labels: {} },
    () => [{ labels: {}, value: pool.totalCount - pool.idleCount }],
  );
  registerGauge(
    meter,
    { name: 'invictus.pg.pool.waiting', description: 'Clients waiting for a connection', unit: '{client}', labels: {} },
    () => [{ labels: {}, value: pool.waitingCount }],
  );
}

export type DomainSources = {
  /** CAIP-2 ids of the chains the indexer follows. */
  readonly chains: readonly string[];
  /** Job kinds of the worker. */
  readonly jobKinds: readonly string[];
  readonly headLagSeconds: () => ReadonlyMap<string, number>;
  readonly queueDepth: () => ReadonlyMap<string, number>;
  readonly queueOldestAgeSeconds: () => ReadonlyMap<string, number>;
  /** Absent when no row waits. */
  readonly outboxOldestAgeSeconds: () => number | undefined;
  readonly liveSockets: () => number;
};

const perKey = <K extends string>(label: K, values: ReadonlyMap<string, number>) =>
  [...values].map(([key, value]) => ({ labels: { [label]: key } as { [P in K]: string }, value }));

/** The four domain gauges: head lag, queue depth and age, oldest undispatched outbox row, live sockets. */
export function registerDomainGauges(meter: Meter, sources: DomainSources): void {
  const chain = { chain: sources.chains };
  const kind = { kind: sources.jobKinds };
  registerGauge(
    meter,
    { name: 'invictus.indexer.head_lag', description: 'Seconds behind the chain head', unit: 's', labels: chain },
    () => perKey('chain', sources.headLagSeconds()),
  );
  registerGauge(
    meter,
    { name: 'invictus.worker.queue.depth', description: 'Jobs waiting', unit: '{job}', labels: kind },
    () => perKey('kind', sources.queueDepth()),
  );
  registerGauge(
    meter,
    { name: 'invictus.worker.queue.oldest_age', description: 'Age of the oldest waiting job', unit: 's', labels: kind },
    () => perKey('kind', sources.queueOldestAgeSeconds()),
  );
  registerGauge(
    meter,
    {
      name: 'invictus.worker.outbox.oldest_age',
      description: 'Age of the oldest undispatched row',
      unit: 's',
      labels: {},
    },
    () => {
      const age = sources.outboxOldestAgeSeconds();
      return age === undefined ? [] : [{ labels: {}, value: age }];
    },
  );
  registerGauge(
    meter,
    { name: 'invictus.api.live.sockets', description: 'Open live sockets', unit: '{socket}', labels: {} },
    () => [{ labels: {}, value: sources.liveSockets() }],
  );
}
