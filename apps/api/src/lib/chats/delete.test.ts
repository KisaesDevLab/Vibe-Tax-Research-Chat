import { describe, expect, it, vi } from 'vitest';

const getSetting = vi.fn();
const getDb = vi.fn();
vi.mock('../settings-store.js', () => ({ getSetting: () => getSetting() }));
vi.mock('@vibe/db', () => ({ getDb: () => getDb() }));
import { chatRetentionDays, runChatRetention } from './delete.js';

describe('chat retention', () => {
  it('accepts only a whole number of days in range', async () => {
    getSetting.mockResolvedValue(365);
    expect(await chatRetentionDays()).toBe(365);
  });

  it('never deletes on an unset or damaged setting', async () => {
    for (const v of [null, 0, 1, -5, 29, 45.5, 1e9, '365', NaN, { days: 90 }, true]) {
      getSetting.mockResolvedValue(v);
      expect(await runChatRetention()).toEqual({ deleted: 0, failed: 0 });
    }
    expect(getDb).not.toHaveBeenCalled();
  });
});
