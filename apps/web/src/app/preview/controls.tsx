'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { MOCK_SEED } from '../../../mocks/config.ts';
import { SCENARIOS } from '../../../mocks/handlers/pools.ts';
export function PreviewControls() {
  const [scenario, setScenario] = useState('healthy');
  const [epoch, setEpoch] = useState('');
  const [frozen, setFrozen] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    try {
      const value = JSON.parse(localStorage.getItem('invictus.mock-config') ?? '{}');
      setScenario(value.scenario ?? 'healthy');
      setEpoch(value.epoch ? String(value.epoch) : '');
      setFrozen(value.frozen ?? false);
    } catch {
      /* Defaults remain valid. */
    }
  }, []);
  const apply = () => {
    const at = epoch ? Number(epoch) : undefined;
    if (at !== undefined && (!Number.isSafeInteger(at) || at < 1_700_000_000 || at > 2_000_000_000)) {
      setError('Enter Unix seconds between 1700000000 and 2000000000.');
      return;
    }
    try {
      localStorage.setItem('invictus.mock-config', JSON.stringify({ scenario, ...(at ? { epoch: at } : {}), frozen }));
      window.location.assign('/');
    } catch {
      setError('Browser storage is unavailable.');
    }
  };
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col gap-6 px-5 py-12 text-fg">
      <h1 className="font-semibold text-title text-white">Preview controls</h1>
      <p className="num text-fg-soft">Reproducible seed: {MOCK_SEED}</p>
      <label className="flex flex-col gap-2">
        Scenario
        <select
          className="h-11 rounded-control bg-raised px-3 text-white"
          value={scenario}
          onChange={(event) => setScenario(event.target.value)}
        >
          {SCENARIOS.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-2">
        Replay epoch (Unix seconds, optional)
        <input
          className="h-11 rounded-control bg-raised px-3 text-white"
          inputMode="numeric"
          value={epoch}
          onChange={(event) => setEpoch(event.target.value)}
          placeholder="Current time"
        />
      </label>
      <label className="flex min-h-11 items-center gap-3">
        <input type="checkbox" checked={frozen} onChange={(event) => setFrozen(event.target.checked)} />
        Freeze time for an exact replay
      </label>
      {error ? (
        <p role="alert" className="text-neg">
          {error}
        </p>
      ) : null}
      <Button size="touchFull" onClick={apply}>
        Apply and open terminal
      </Button>
      <Button asChild variant="quiet" size="touchFull">
        <Link prefetch={false} href="/">
          Back to terminal
        </Link>
      </Button>
    </main>
  );
}
