import type { PoolPathIdentity } from '@invictus/schemas';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { queryKeys } from '@/api';
import { poolKeyOf } from '../model/listed';
import type { PoolLive } from '../model/live';
import { steadyNow } from '../model/steady-clock';

const readDevice = () => ({ clock: Date.now(), steady: steadyNow() });

/**
 * The time now in whole seconds, moving on by itself, for the age of a reading. The stream says the server's time, so
 * from there it only counts what passed on the device since: a device clock that is wrong, or is set back meanwhile,
 * does not change an age.
 * Before that it is the device's clock, held to be no earlier than `known`, the time of the last answer.
 */
export function useNow(identity: PoolPathIdentity, live: PoolLive | null, known: number) {
  const client = useQueryClient();
  const [device, setDevice] = useState(readDevice);
  useEffect(() => {
    const timer = window.setInterval(() => setDevice(readDevice()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const received = client.getQueryState(queryKeys.poolLive(poolKeyOf(identity)))?.dataUpdatedAt;
  if (live && received) return live.asOf + Math.max(0, Math.floor(device.steady / 1000) - Math.floor(received / 1000));
  return Math.max(Math.floor(device.clock / 1000), live?.asOf ?? known);
}
