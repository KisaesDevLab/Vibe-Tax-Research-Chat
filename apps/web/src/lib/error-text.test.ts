import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { describeError } from './error-text';

describe('describeError', () => {
  it('explains known codes', () => {
    expect(describeError(new ApiError(401, { error: 'invalid_credentials' }))).toMatch(/incorrect/);
    expect(describeError(new ApiError(402, { error: 'spend_cap_exceeded' }))).toMatch(/limit/);
    expect(describeError(new ApiError(403, { error: 'read_only_role' }))).toMatch(/can view/);
  });

  it('never shows a code it does not know', () => {
    for (const status of [400, 401, 403, 404, 413, 429, 500, 503]) {
      const text = describeError(new ApiError(status, { error: 'some_new_code' }));
      expect(text).not.toContain('some_new_code');
      expect(text).toMatch(/\.$/);
    }
    expect(describeError(new Error('raw_code'), 'It failed.')).toBe('It failed.');
    expect(describeError(new Error('constructor'), 'It failed.')).toBe('It failed.');
  });

  it('names the connection when no response arrived', () => {
    expect(describeError(new TypeError('Failed to fetch'))).toMatch(/could not reach the server/i);
  });
});
