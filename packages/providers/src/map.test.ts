import { tokenPageSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../tests/fakes/fetch.ts';
import { geckoterminalTokenDisplay } from './adapters/geckoterminal.ts';

/** What the token page does with a declared value: the stamp the contract asks for, around the mapped value. */
const stamped = (value: unknown, source: string, observedAt: number) => ({ value, source, observedAt });

describe('declared token text', () => {
  it('maps every GeckoTerminal token-info fixture to values that parse with the token page', async () => {
    for (const name of ['base', 'hyperevm', 'solana']) {
      const { reading } = await geckoterminalTokenDisplay(
        fakeDeps({ body: fixture(`geckoterminal-token-info-${name}`) }),
        'base',
        '0xa',
      );
      if ('unavailable' in reading) {
        expect(reading.unavailable, name).toBe('token declares nothing to display');
        continue;
      }
      const { value, source, observedAt } = reading;
      if (value.description !== undefined)
        expect(
          tokenPageSchema.shape.description.safeParse(stamped(value.description, source, observedAt)).success,
          name,
        ).toBe(true);
      expect(tokenPageSchema.shape.links.safeParse(stamped(value.links, source, observedAt)).success, name).toBe(true);
      expect(tokenPageSchema.shape.socials.safeParse(stamped(value.socials, source, observedAt)).success, name).toBe(
        true,
      );
    }
  });
});
