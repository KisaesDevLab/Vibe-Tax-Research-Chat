/**
 * "Licensed to <firm name>" through the real app (createApp): real tokens, roles
 * and error handler; the settings table and the audit log are in memory.
 * Pins: dormant (as shipped) the app is what it was before; awake, any valid key
 * gives the name to signed-in users only, and nothing else ever depends on it.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHIPPED_LICENSING, type ShippedLicensing } from './shipped.js';

const mem = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  audit: [] as Array<Record<string, unknown>>,
  logged: [] as string[],
  licenseReads: 0,
  fail: '' as '' | 'reads' | 'writes',
}));

vi.mock('../lib/settings-store.js', () => ({
  getSetting: async (k: string) => {
    if (k === 'license_key') {
      mem.licenseReads++;
      if (mem.fail === 'reads') throw new Error('database is down');
    }
    return mem.settings.get(k) ?? null;
  },
  setSetting: async (k: string, v: unknown) => {
    // The driver's error carries the bound values, and newer Drizzle versions
    // put them in the message as well.
    if (mem.fail === 'writes') {
      const parameters = [k, JSON.stringify(v)];
      throw Object.assign(new Error(`insert failed, params: ${parameters.join()}`), { parameters });
    }
    mem.settings.set(k, v);
  },
  deleteSetting: async (k: string) => void mem.settings.delete(k),
}));
vi.mock('../lib/audit.js', () => ({
  audit: async (row: Record<string, unknown>) => void mem.audit.push(row),
}));
// The real logger's redaction and error scrubbing, written to memory.
vi.mock('../lib/logger.js', async () => {
  const { default: pino } = await import('pino');
  const { LOG_REDACT, scrubErr } = await import('../lib/request-log.js');
  const sink = { write: (line: string) => void mem.logged.push(line) };
  return {
    logger: pino(
      {
        level: 'info',
        redact: LOG_REDACT,
        serializers: { err: pino.stdSerializers.wrapErrorSerializer(scrubErr) },
      },
      sink,
    ),
  };
});
// Nothing here needs Redis, a queue or the database.
vi.mock('../lib/redis.js', () => ({ getRedis: () => ({}), pingRedis: async () => false }));
vi.mock('bullmq', () => ({ Queue: class {}, Worker: class {}, QueueEvents: class {} }));
vi.mock('../routes/admin/bull-board.js', () => ({
  mountBullBoard: () => ({
    getRouter: () => (_q: unknown, _s: unknown, next: () => void) => next(),
  }),
}));
vi.mock('../lib/rate-limit.js', () => {
  const pass = (_q: unknown, _s: unknown, next: () => void) => next();
  return {
    loginLimiter: pass,
    setupBootstrapLimiter: pass,
    forgotPasswordLimiter: pass,
    resetPasswordLimiter: pass,
    ssoLimiter: pass,
    clientErrorLimiter: pass,
  };
});

// ── keys, signed with pairs made when the tests run; nothing in the app signs one ──
const pairs = { kfirst: generateKeyPairSync('ed25519'), knext: generateKeyPairSync('ed25519') };
type Kid = keyof typeof pairs;
function signed(prefix: string, kid: Kid, payload: object): string {
  const text = prefix + Buffer.from(JSON.stringify({ kid, ...payload })).toString('base64url');
  const sig = sign(null, Buffer.from(text), pairs[kid].privateKey);
  return `${text}.${sig.toString('base64url')}`;
}
const FIRM = { id: 'firm_01MADEUP0000000000000000AA', name: 'Example CPA LLC' };
const idOf = (n: number) => `VMF-TEST-${String(n).padStart(4, '0')}`;
/** A key for a made-up firm; a higher `n` is a newer key. */
function keyFor(n: number, over: { kid?: Kid; [field: string]: unknown } = {}): string {
  const { kid = 'kfirst', ...rest } = over;
  return signed('VMF1.', kid, {
    key_id: idOf(n),
    seq: n,
    firm: FIRM,
    issued: '2026-12-20',
    entitlements: [],
    ...rest,
  });
}
const cancelled = (...n: number[]) =>
  signed('VMFR1.', 'kfirst', { issued: '2027-01-01', seq: 1, key_ids: n.map(idOf) });
/** A version that trusts only the first of the two signers. */
const trusting = (over: Partial<ShippedLicensing> = {}): ShippedLicensing => ({
  keys: { kfirst: pairs.kfirst.publicKey.export({ format: 'jwk' }).x! },
  revocations: null,
  ...over,
});

const dir = mkdtempSync(join(tmpdir(), 'trc-license-'));
const keyFile = join(dir, 'license.vmf');
const ADMIN = '/api/admin/license';
type Role = 'admin' | 'user' | 'viewer';
let createApp: typeof import('../app.js').createApp;
let tokenFor: (role: Role) => string;

beforeAll(async () => {
  const env = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
    REDIS_URL: 'redis://127.0.0.1:1',
    MASTER_KEY: '0'.repeat(64),
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    VIBE_LICENSE_FILE: keyFile,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  ({ createApp } = await import('../app.js'));
  const { signAccess } = await import('../lib/jwt.js');
  tokenFor = (role) => signAccess({ sub: `u-${role}`, role, email: `${role}@x.test` });
}, 60_000);
beforeEach(() => {
  mem.settings.clear();
  mem.audit.length = 0;
  mem.logged.length = 0;
  mem.licenseReads = 0;
  mem.fail = '';
});
afterEach(() => rmSync(keyFile, { force: true }));
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

type Method = 'get' | 'put' | 'delete';
async function call(app: Express, method: Method, path: string, as?: Role, body?: object) {
  let r = request(app)[method](path);
  if (as) r = r.set('Authorization', `Bearer ${tokenFor(as)}`);
  const res = await (body ? r.send(body) : r);
  return { status: res.status, body: res.body as Record<string, unknown> };
}
const nameSeen = async (app: Express) =>
  (await call(app, 'get', '/api/license', 'user')).body.firm_name;

describe('as shipped (no trusted signing key)', () => {
  it('ships none yet', () => expect(SHIPPED_LICENSING).toEqual({ keys: {}, revocations: null }));

  it('answers every license path like an unknown one, and reads neither setting nor file', async () => {
    mem.settings.set('license_key', { key: keyFor(1), key_id: idOf(1) });
    writeFileSync(keyFile, keyFor(2));
    const app = createApp();
    const paths: Array<[Method, string, object?]> = [
      ['get', '/api/license'],
      ['get', ADMIN],
      ['put', ADMIN, { key: keyFor(3) }],
      ['delete', ADMIN],
    ];
    for (const [method, path, body] of paths) {
      for (const who of [undefined, 'user', 'admin'] as const) {
        const r = await call(app, method, path, who, body);
        const unknown = await call(app, method, `${path}-nothing`, who, body);
        expect(unknown.status).toBe(404);
        expect(r).toEqual({ status: 404, body: { ...unknown.body, path } });
      }
    }
    expect(mem.licenseReads).toBe(0);
    expect(mem.audit).toEqual([]);
  });

  it('does not change what the web app reads at start', async () => {
    const r = await call(createApp(), 'get', '/api/config', 'admin');
    expect(r.body).toEqual({ planning_enabled: false, chat_masking_enabled: false });
  });
});

describe('a version that trusts a signing key', () => {
  it('works the same without a key: no name, nothing asked', async () => {
    const app = createApp(trusting());
    expect(await call(app, 'get', '/api/license', 'user')).toEqual({
      status: 200,
      body: { firm_name: null },
    });
    expect((await call(app, 'get', ADMIN, 'admin')).body).toEqual({
      firm_name: null,
      key_id: null,
      saved: null,
      file: null,
    });
    expect((await call(app, 'get', '/api/config', 'user')).body.license_enabled).toBe(true);
  });

  it('shows the name to everyone once an admin saves a key, and audits only its id', async () => {
    const app = createApp(trusting());
    const key = keyFor(7);
    // Pasted from an email that broke it over lines.
    const pasted = `  ${key.slice(0, 40)}\n${key.slice(40)}\n`;
    expect(await call(app, 'put', ADMIN, 'admin', { key: pasted })).toEqual({
      status: 200,
      body: {
        firm_name: FIRM.name,
        key_id: idOf(7),
        saved: { key_id: idOf(7), problem: null },
        file: null,
      },
    });
    // The settings route that reads any setting by name does not give the text away.
    expect(await call(app, 'get', '/api/admin/settings/license_key', 'admin')).toEqual({
      status: 403,
      body: { error: 'use_dedicated_endpoint' },
    });
    for (const who of ['admin', 'user', 'viewer'] as const) {
      expect((await call(app, 'get', '/api/license', who)).body).toEqual({ firm_name: FIRM.name });
    }
    expect(mem.audit).toEqual([
      expect.objectContaining({
        actor_user_id: 'u-admin',
        action: 'admin.settings.license.set',
        metadata: { key_id: idOf(7) },
      }),
    ]);
    expect((await call(app, 'delete', ADMIN, 'admin')).body).toMatchObject({
      firm_name: null,
      saved: null,
    });
    expect(mem.settings.size).toBe(0);
    expect(mem.audit[1]).toMatchObject({
      action: 'admin.settings.license.delete',
      metadata: { key_id: idOf(7) },
    });
    await call(app, 'delete', ADMIN, 'admin'); // nothing left: no second row
    expect(mem.audit).toHaveLength(2);
    expect(mem.logged.length).toBeGreaterThan(0);
    expect(JSON.stringify([mem.audit, mem.logged])).not.toContain('VMF1.');
  });

  it('never looks at the product lines', async () => {
    const old = { major: 1, free_majors_until: '2020-01-01' };
    for (const entitlements of [
      [],
      [{ product: 'mybooks', level: 'pro', seats: 1, ...old }],
      [{ product: 'qms', level: 'developer', ...old }],
      [{ product: 'something-new', level: 'pro' }],
    ]) {
      mem.settings.set('license_key', { key: keyFor(1, { entitlements }), key_id: idOf(1) });
      expect(await nameSeen(createApp(trusting()))).toBe(FIRM.name);
    }
  });

  it('takes the newest valid key of the saved one and the file, and reads the file again each time', async () => {
    const app = createApp(trusting());
    const named = (n: number, name: string) => keyFor(n, { firm: { ...FIRM, name } });
    writeFileSync(keyFile, `${named(5, 'From file')}\n`);
    expect(await nameSeen(app)).toBe('From file');
    mem.settings.set('license_key', { key: named(6, 'Saved'), key_id: idOf(6) });
    expect(await nameSeen(app)).toBe('Saved');
    writeFileSync(keyFile, named(8, 'Newer file'));
    expect(await nameSeen(app)).toBe('Newer file');
    const old = await call(app, 'put', ADMIN, 'admin', { key: named(7, 'Older') });
    expect(old).toMatchObject({ status: 409, body: { error: 'license_key_older' } });
    expect(old.body.message).toContain(idOf(8));
    expect(mem.settings.get('license_key')).toMatchObject({ key_id: idOf(6) });
    // A file that is broken does not hide the saved key.
    writeFileSync(keyFile, 'not a key');
    expect((await call(app, 'get', ADMIN, 'admin')).body).toMatchObject({
      firm_name: 'Saved',
      key_id: idOf(6),
      file: { key_id: null, problem: expect.stringContaining('not a license key') },
    });
  });

  it('refuses a key it cannot use when saving, and says why without repeating it', async () => {
    const app = createApp(trusting({ revocations: cancelled(3) }));
    const good = keyFor(1);
    const cases: Array<[string, RegExp]> = [
      ['hello', /not a license key/],
      [good.slice(0, -30), /changed or lost|not a whole/],
      [good.replace(/\.[^.]+$/, ''), /not a whole/],
      [keyFor(2, { kid: 'knext' }), /cannot check this license key/],
      [keyFor(3), /was canceled/],
      [keyFor(4, { firm: { id: 'x' } }), /cannot read this license key/],
    ];
    for (const [key, say] of cases) {
      const r = await call(app, 'put', ADMIN, 'admin', { key });
      expect(r).toMatchObject({ status: 400, body: { error: 'license_key_refused' } });
      expect(r.body.message).toMatch(say);
    }
    for (const body of [
      {},
      { key: 5 },
      { key: '' },
      { key: good, seats: 3 },
      { key: 'V'.repeat(20_001) },
    ]) {
      expect(await call(app, 'put', ADMIN, 'admin', body)).toEqual({
        status: 400,
        body: { error: 'bad_request' },
      });
    }
    expect(mem.settings.size).toBe(0);
    expect(mem.audit).toEqual([]);
    expect(JSON.stringify(mem.logged)).not.toContain('VMF1.');
  });

  it.each([
    ['cancelled', keyFor(3)],
    ['tampered', `${keyFor(1).slice(0, -8)}AAAAAAAA`],
    ['signed by someone else', keyFor(2, { kid: 'knext' })],
    ['damaged', 'VMF1.x'],
  ])('a saved key that is %s only means no name', async (_what, key) => {
    mem.settings.set('license_key', { key, key_id: idOf(9) });
    const app = createApp(trusting({ revocations: cancelled(3) }));
    expect(await call(app, 'get', '/api/license', 'user')).toEqual({
      status: 200,
      body: { firm_name: null },
    });
    expect((await call(app, 'get', ADMIN, 'admin')).body).toEqual({
      firm_name: null,
      key_id: null,
      saved: { key_id: idOf(9), problem: expect.any(String) },
      file: null,
    });
    // And any good key replaces it, newer or not.
    const saved = await call(app, 'put', ADMIN, 'admin', { key: keyFor(1) });
    expect(saved.body.firm_name).toBe(FIRM.name);
  });

  it('survives a setting, a file, a list and a signing key it cannot use', async () => {
    for (const odd of ['text', 5, {}, { key: 5 }]) {
      mem.settings.set('license_key', odd);
      expect(await nameSeen(createApp(trusting({ revocations: 'VMFR1.broken' })))).toBeNull();
    }
    mem.settings.set('license_key', { key: keyFor(1), key_id: idOf(1) });
    const broken = { keys: { kfirst: 'too-short' }, revocations: cancelled(1) };
    expect(await nameSeen(createApp(broken))).toBeNull();
    writeFileSync(keyFile, 'V'.repeat(20_000));
    expect(await nameSeen(createApp(trusting()))).toBe(FIRM.name);
  });

  it('a failing database costs the name only, and a failed save does not log the key', async () => {
    const app = createApp(trusting());
    mem.fail = 'reads';
    expect(await call(app, 'get', '/api/license', 'user')).toEqual({
      status: 200,
      body: { firm_name: null },
    });
    expect((await call(app, 'get', '/api/config', 'user')).status).toBe(200);
    mem.fail = 'writes';
    const r = await call(app, 'put', ADMIN, 'admin', { key: keyFor(1) });
    expect(r).toEqual({
      status: 500,
      body: {
        error: 'license_key_not_saved',
        message: 'The license key could not be saved. Try again.',
      },
    });
    expect(JSON.stringify(mem.logged)).toContain('the license key could not be saved');
    expect(JSON.stringify([r.body, mem.logged, mem.audit])).not.toContain('VMF1.');
    expect(mem.audit).toEqual([]);
  });

  it('only signed-in users get the name; only admins see and change the key', async () => {
    mem.settings.set('license_key', { key: keyFor(1), key_id: idOf(1) });
    const app = createApp(trusting());
    expect((await call(app, 'get', '/api/license')).status).toBe(401);
    const admin: Array<[Method, object?]> = [['get'], ['put', { key: keyFor(2) }], ['delete']];
    for (const [method, body] of admin) {
      expect((await call(app, method, ADMIN, undefined, body)).status).toBe(401);
      expect((await call(app, method, ADMIN, 'user', body)).status).toBe(403);
      expect((await call(app, method, ADMIN, 'viewer', body)).status).toBe(403);
    }
    expect(mem.settings.get('license_key')).toMatchObject({ key_id: idOf(1) });
    const health = await call(app, 'get', '/api/health');
    expect([health.status, JSON.stringify(health.body).includes(FIRM.name)]).toEqual([200, false]);
  });
});
