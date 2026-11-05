import { describe, expect, it } from 'vitest';
import { firstAnswer } from './resolve.ts';

const value = (source: 'codex') => ({ value: 1, source, observedAt: 1 });

describe('firstAnswer', () => {
  it('stops at the first answer and spends only what was asked', async () => {
    const asked: string[] = [];
    const answered = await firstAnswer(['dexscreener', 'geckoterminal'], async (source) => {
      asked.push(source);
      return { reading: value('codex'), cost: 2 };
    });
    expect(asked).toEqual(['dexscreener']);
    expect(answered.cost).toBe(2);
  });

  it('skips a source without an adapter and falls through a failure, adding the costs', async () => {
    const answered = await firstAnswer(['mobula', 'dexscreener', 'geckoterminal'], (source) =>
      source === 'mobula'
        ? undefined
        : Promise.resolve(
            source === 'dexscreener'
              ? { reading: { unavailable: 'status 500' }, cost: 1 }
              : { reading: value('codex'), cost: 3 },
          ),
    );
    expect(answered).toEqual({ reading: value('codex'), cost: 4 });
  });

  it('is unavailable with every reason when nobody answers, and with a reason when nobody can be asked', async () => {
    const failed = await firstAnswer(['dexscreener', 'geckoterminal'], async (source) => ({
      reading: { unavailable: `${source} down` },
      cost: 1,
    }));
    expect(failed).toEqual({
      reading: { unavailable: 'dexscreener: dexscreener down; geckoterminal: geckoterminal down' },
      cost: 2,
    });
    expect(await firstAnswer([], () => undefined)).toEqual({
      reading: { unavailable: 'no source can be asked' },
      cost: 0,
    });
  });
});
