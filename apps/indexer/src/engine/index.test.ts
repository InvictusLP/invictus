import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { defineChain, finality, follow, identity, time } from './define.ts';
import { start } from './index.ts';
import { buildRegistry } from './registry.ts';
import { defaultRuntimeSettings } from './runtime/settings.ts';
import type { Clock } from './runtime/supervisor.ts';

const id = createChainId('eip155:4663');
const registry = buildRegistry({
  chains: [
    defineChain({
      id,
      follow: follow.perBlock(),
      finality: finality.instant(),
      time: time.headerSeconds(),
      identity: identity.logIndex(),
      audit: { lag: 1 },
    }),
  ],
  protocols: [],
  enabled: [],
});

describe('start', () => {
  it('aborts every runner on stop and reports the drain', async () => {
    const clock: Clock = {
      now: () => 0,
      sleep: (_ms, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve())),
      random: () => 0,
    };
    const aborted: string[] = [];
    const engine = start({
      chains: registry.chains,
      clock,
      settings: () => defaultRuntimeSettings,
      run: (chain, signal) =>
        new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => {
            aborted.push(chain);
            resolve();
          }),
        ),
      onCrash: () => {},
      onHalt: () => {},
    });
    expect(await engine.stop()).toEqual({ drained: true, failures: [] });
    expect(aborted).toEqual([id]);
  });

  it('keeps a supervisor that throws handled and reports it on stop', async () => {
    const clock: Clock = {
      now: () => 0,
      sleep: () => Promise.resolve(),
      random: () => 0,
    };
    const fault = new Error('reporter down');
    const engine = start({
      chains: registry.chains,
      clock,
      settings: () => ({ ...defaultRuntimeSettings, crashLimit: 2 }),
      run: () => Promise.reject(new Error('boom')),
      onCrash: () => {},
      onHalt: () => {
        throw fault;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await engine.stop()).failures).toEqual([{ chain: id, error: fault }]);
  });
});
