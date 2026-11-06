import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { remove } from '@/api';
import { useAccountId } from '@/providers/auth';
import { useEndSessions } from './use-sessions';

vi.mock('@/api', async (original) => ({ ...(await original<typeof import('@/api')>()), remove: vi.fn() }));
vi.mock('@/providers/auth', () => ({ useAccountId: vi.fn() }));

type Ends = ReturnType<typeof useEndSessions>;

function Harness({ onRender }: { onRender: (ends: Ends) => void }) {
  onRender(useEndSessions());
  return null;
}

function mount() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  let ends: Ends | undefined;
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Harness
        onRender={(rendered) => {
          ends = rendered;
        }}
      />
    </QueryClientProvider>,
  );
  if (!ends) throw new Error('the hook did not render');
  return { ...ends, invalidate };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(useAccountId).mockReturnValue('account-1');
});

describe('ending sessions', () => {
  it('ends one session by its id and reads the list again', async () => {
    vi.mocked(remove).mockResolvedValue(undefined);
    const ends = mount();
    await ends.one.mutateAsync('sess/with space');
    expect(remove).toHaveBeenCalledWith('/v1/me/sessions/sess%2Fwith%20space');
    expect(ends.invalidate).toHaveBeenCalledWith({ queryKey: ['me', 'account-1', 'sessions'] });
  });

  it('ends every other session in one call', async () => {
    vi.mocked(remove).mockResolvedValue(undefined);
    const ends = mount();
    await ends.others.mutateAsync();
    expect(remove).toHaveBeenCalledWith('/v1/me/sessions');
  });

  it('reads the list again after a refusal, so it shows what the API holds', async () => {
    vi.mocked(remove).mockRejectedValue(new Error('refused'));
    const ends = mount();
    await expect(ends.one.mutateAsync('sess-1')).rejects.toThrow('refused');
    expect(ends.invalidate).toHaveBeenCalled();
  });
});
