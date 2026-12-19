import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';

vi.mock('../lib/jwt.js', () => ({ verifyAccess: vi.fn() }));

import { requireWriter } from './auth.js';

function run(role: string, method: string, originalUrl = '/api/chats') {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  requireWriter(
    { method, originalUrl, auth: { user_id: 'u', email: 'e', role } } as unknown as Request,
    res as unknown as Response,
    next,
  );
  return { status: res.status.mock.calls[0]?.[0], passed: next.mock.calls.length === 1 };
}

describe('requireWriter', () => {
  it('lets a viewer read and nothing else', () => {
    expect(run('viewer', 'GET')).toEqual({ status: undefined, passed: true });
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      expect(run('viewer', method)).toEqual({ status: 403, passed: false });
    }
  });

  it('lets a viewer use a POST that only reads, and no neighbour of it', () => {
    const suggest = '/api/planning/strategies/suggest';
    expect(run('viewer', 'POST', suggest).passed).toBe(true);
    expect(run('viewer', 'POST', `${suggest}?x=1`).passed).toBe(true);
    expect(run('viewer', 'DELETE', suggest).passed).toBe(false);
    expect(run('viewer', 'POST', `${suggest}/other`).passed).toBe(false);
    expect(run('viewer', 'POST', '/api/planning/plans').passed).toBe(false);
  });

  it('does not restrict users and admins', () => {
    expect(run('user', 'DELETE').passed).toBe(true);
    expect(run('admin', 'POST').passed).toBe(true);
  });
});
