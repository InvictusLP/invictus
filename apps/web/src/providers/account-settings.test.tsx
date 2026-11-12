import { type SettingsDocument, settingsDocumentSchema } from '@invictus/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSettings } from '../../mocks/handlers/settings';

const state = vi.hoisted(() => ({
  account: 'acct-1' as string | null,
  document: undefined as SettingsDocument | undefined,
  patch: vi.fn(),
  cleanups: [] as (() => void)[],
}));
vi.mock('react', async (original) => ({
  ...(await original<object>()),
  useEffect: (effect: () => undefined | (() => void)) => {
    const cleanup = effect();
    if (cleanup) state.cleanups.push(cleanup);
  },
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
const client = {
  fetchQuery: vi.fn(async () => state.document),
  cancelQueries: vi.fn(),
  getQueryData: () => state.document,
  setQueryData: (_key: unknown, value: SettingsDocument) => {
    state.document = value;
  },
  invalidateQueries: vi.fn(),
};
vi.mock('@tanstack/react-query', () => ({
  queryOptions: (options: unknown) => options,
  useQuery: () => ({ data: state.document }),
  useQueryClient: () => client,
}));
vi.mock('@/api', async (original) => ({ ...(await original<object>()), patch: state.patch }));
vi.mock('./auth', () => ({ useAccountId: () => state.account }));
vi.mock('@/components/ui/toast', () => ({ notices: { actionFailed: vi.fn() } }));

import { AccountSettings } from './account-settings';
import { PreferencesProvider, usePreferences } from './preferences';

let preferences: ReturnType<typeof usePreferences>;
function Capture() {
  preferences = usePreferences();
  return null;
}
function show() {
  renderToStaticMarkup(
    <PreferencesProvider>
      <AccountSettings />
      <Capture />
    </PreferencesProvider>,
  );
}

beforeEach(() => {
  state.account = 'acct-1';
  state.patch.mockReset();
  client.invalidateQueries.mockClear();
  client.cancelQueries.mockClear();
  client.fetchQuery.mockReset().mockImplementation(async () => state.document);
  state.document = settingsDocumentSchema.parse(createSettings('healthy').read(1).body);
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
});
afterEach(() => {
  for (const cleanup of state.cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

it('queues a reset after edits, resets every API field with null, and applies the server answer', async () => {
  show();
  const initial = settingsDocumentSchema.parse(state.document);
  const edited = { ...initial, revision: initial.revision + 1 };
  const reset = {
    ...initial,
    settings: { ...initial.settings, slippagePercent: '2', maxGasUsd: '12' },
    revision: edited.revision + 1,
  };
  state.patch.mockResolvedValueOnce(edited).mockResolvedValueOnce(reset);
  preferences.set({ slippagePercent: '4' });
  preferences.reset();
  await vi.waitFor(() => expect(state.document).toBe(reset));
  expect(state.patch).toHaveBeenNthCalledWith(
    2,
    '/v1/me/settings',
    { revision: edited.revision, changes: Object.fromEntries(Object.keys(initial.settings).map((key) => [key, null])) },
    settingsDocumentSchema,
    { idempotencyKey: expect.stringMatching(/^settings-/) },
  );
  show();
  expect(preferences.slippagePercent).toBe('2');
  expect(preferences.maxGasUsd).toBe('12');
});

it('resets a visitor locally without a settings request', () => {
  state.account = null;
  state.document = undefined;
  show();
  const original = preferences.theme;
  preferences.set({ theme: 'cobalt' });
  preferences.reset();
  show();
  expect(preferences.theme).toBe(original);
  expect(state.patch).not.toHaveBeenCalled();
});

it('refetches and restores API values when a reset is refused', async () => {
  show();
  const authoritative = settingsDocumentSchema.parse(state.document);
  state.patch.mockRejectedValueOnce(new Error('refused'));
  preferences.reset();
  await vi.waitFor(() => expect(client.invalidateQueries).toHaveBeenCalled());
  show();
  expect(preferences.maxGasUsd).toBe(authoritative.settings.maxGasUsd);
});

it('discards queued writes when the session ends before they start', async () => {
  show();
  preferences.set({ slippagePercent: '4' });
  for (const cleanup of state.cleanups.splice(0)) cleanup();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(client.fetchQuery).not.toHaveBeenCalled();
  expect(state.patch).not.toHaveBeenCalled();
  expect(client.cancelQueries).toHaveBeenCalled();
});

it('discards an old session read before writing or restoring preferences', async () => {
  let finish!: (value: SettingsDocument) => void;
  client.fetchQuery.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  show();
  const initial = state.document;
  preferences.set({ slippagePercent: '4' });
  preferences.reset();
  await vi.waitFor(() => expect(client.fetchQuery).toHaveBeenCalledOnce());
  for (const cleanup of state.cleanups.splice(0)) cleanup();
  preferences.set({ slippagePercent: '3' });
  finish(settingsDocumentSchema.parse(initial));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(state.patch).not.toHaveBeenCalled();
  expect(client.invalidateQueries).not.toHaveBeenCalled();
  expect(state.document).toBe(initial);
  renderToStaticMarkup(
    <PreferencesProvider>
      <Capture />
    </PreferencesProvider>,
  );
  expect(preferences.slippagePercent).toBe('3');
});

it('ignores a write response from a session that ended', async () => {
  let finish!: (value: SettingsDocument) => void;
  state.patch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  show();
  const initial = state.document;
  preferences.set({ slippagePercent: '4' });
  await vi.waitFor(() => expect(state.patch).toHaveBeenCalledOnce());
  for (const cleanup of state.cleanups.splice(0)) cleanup();
  preferences.set({ slippagePercent: '3' });
  finish({ ...settingsDocumentSchema.parse(initial), revision: 99 });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(state.document).toBe(initial);
  renderToStaticMarkup(
    <PreferencesProvider>
      <Capture />
    </PreferencesProvider>,
  );
  expect(preferences.slippagePercent).toBe('3');
});
