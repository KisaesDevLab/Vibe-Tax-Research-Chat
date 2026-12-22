import { beforeEach, describe, expect, it, vi } from 'vitest';

const getSetting = vi.fn();
vi.mock('../settings-store.js', () => ({ getSetting: (k: string) => getSetting(k) }));
import { chatMasker } from './chat-mask.js';

const TEXT = 'Client SSN 123-45-6789, sold on 03/15/2024 under § 1031.';

describe('chatMasker', () => {
  beforeEach(() => {
    getSetting.mockReset();
  });

  it('leaves text alone while the setting is off or absent', async () => {
    for (const v of [null, false]) {
      getSetting.mockResolvedValue(v);
      expect((await chatMasker())(TEXT)).toBe(TEXT);
    }
  });

  it('masks identifiers but keeps the dates and cites a question depends on', async () => {
    getSetting.mockResolvedValue(true);
    const out = (await chatMasker())(TEXT);
    expect(out).not.toContain('6789');
    expect(out).toContain('03/15/2024 under § 1031');
  });

  it('throws rather than passing text through when the setting cannot be read', async () => {
    getSetting.mockImplementation(() => {
      throw new Error('db down');
    });
    await expect(chatMasker()).rejects.toThrow('db down');
  });
});
