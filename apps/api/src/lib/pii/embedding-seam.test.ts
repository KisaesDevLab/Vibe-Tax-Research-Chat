// Both retrievals mask the question themselves, so no route can hand the
// embeddings service an unmasked one, and neither sends anything when the
// client names cannot be loaded.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const embed = vi.fn(async (_texts: string[], _kind: string) => ({ vectors: [[]] as number[][] }));
const state = { fail: false };

vi.mock('../embeddings/index.js', () => ({ getEmbeddingsClient: () => ({ embed }) }));
vi.mock('@vibe/db', () => ({
  getDb: () => ({
    select: () => ({
      from: () =>
        state.fail
          ? Promise.reject(new Error('db down'))
          : Promise.resolve([
              { name: 'John Smith', entity_type: 'individual', contacts: [{ name: 'Jane Doe' }] },
            ]),
    }),
  }),
}));

import { retrieveReferenceExcerpts } from '../references/retrieve.js';
import { retrieveClientDocExcerpts } from '../documents/retrieve.js';

const QUESTION = 'John Smith (SSN 123-45-6789, jane.doe@example.com) asked about S-corp basis';

describe('embedding seam', () => {
  beforeEach(() => {
    embed.mockClear();
    state.fail = false;
  });

  it('sends only the masked question', async () => {
    await retrieveReferenceExcerpts(QUESTION);
    await retrieveClientDocExcerpts(QUESTION, { clientId: 'c1' });
    expect(embed).toHaveBeenCalledTimes(2);
    for (const call of embed.mock.calls) {
      const sent = call[0][0]!;
      expect(sent).toContain('S-corp basis');
      for (const piece of ['John', 'Smith', '6789', 'example.com'])
        expect(sent).not.toContain(piece);
    }
  });
});

describe('embedding seam without the names', () => {
  it('sends nothing', async () => {
    vi.resetModules();
    state.fail = true;
    embed.mockClear();
    const { retrieveReferenceExcerpts: ref } = await import('../references/retrieve.js');
    const { retrieveClientDocExcerpts: doc } = await import('../documents/retrieve.js');
    expect(await ref(QUESTION)).toEqual([]);
    expect(await doc(QUESTION, { clientId: 'c1' })).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });
});
