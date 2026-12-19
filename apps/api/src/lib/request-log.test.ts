// The request log keeps no secrets. Builds the request logger the way app.ts
// does (pino with LOG_REDACT, pino-http with requestLogSerializers) around a
// capturing stream, sends the requests that carry secrets in this app, and
// checks the captured lines.
import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { LOG_REDACT, requestLogSerializers, scrubUrl, scrubErr } from './request-log.js';

const SECRETS = {
  bearer: 'bearer-6b1f0c2e9d',
  accessCookie: 'vibe-at-3c7a91d2e4',
  refreshCookie: 'refresh-8e2d4f6a10',
  loginCookie: 'login-cookie-5d9e3b7c21',
  setCookie: 'set-cookie-value-2a4c6e8f',
  oidcCode: 'oidc-code-9f8e7d6c5b',
  oidcState: 'oidc-state-1a2b3c4d5e',
  ssoCode: 'sso-handoff-0d1e2f3a4b',
  resetToken: 'reset-token-7c6b5a4f3e',
  dlToken: 'dl-token-4e5f6a7b8c',
};

function captureApp(serializers?: typeof requestLogSerializers) {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      cb();
    },
  });
  const logger = pino({ level: 'info', redact: LOG_REDACT }, sink);
  const app = express();
  app.use(pinoHttp({ logger, ...(serializers ? { serializers } : {}) }));
  // The SSO callback as the engine answers it: a cookie and the hand-off redirect.
  app.get('/auth/oidc/callback', (_req, res) => {
    res.setHeader('Set-Cookie', `vibe_rt=${SECRETS.setCookie}; Path=/; HttpOnly`);
    res.redirect(302, `/login#sso_code=${SECRETS.ssoCode}`);
  });
  app.get('/api/dl/:token', (_req, res) => {
    res.send('file');
  });
  app.get('/api/me', (_req, res) => {
    res.json({ ok: true });
  });
  return { app, lines };
}

async function sendSecretBearingRequests(app: express.Express) {
  await request(app)
    .get(`/auth/oidc/callback?code=${SECRETS.oidcCode}&state=${SECRETS.oidcState}`)
    .set('Cookie', `vibe_auth_login_abc=${SECRETS.loginCookie}`)
    .expect(302);
  await request(app)
    .get('/api/me')
    .set('Authorization', `Bearer ${SECRETS.bearer}`)
    .set('Cookie', `vibe_at=${SECRETS.accessCookie}; vibe_rt=${SECRETS.refreshCookie}`)
    .set('Referer', `https://tax.example.test/reset?token=${SECRETS.resetToken}`)
    .expect(200);
  await request(app).get(`/api/dl/${SECRETS.dlToken}`).expect(200);
}

const leaked = (lines: string[]) =>
  Object.entries(SECRETS)
    .filter(([, v]) => lines.some((l) => l.includes(v)))
    .map(([k]) => k);

describe('request log', () => {
  it('a captured log line holds no token, cookie, code or hand-off', async () => {
    const { app, lines } = captureApp(requestLogSerializers);
    await sendSecretBearingRequests(app);
    expect(lines).toHaveLength(3);
    expect(leaked(lines)).toEqual([]);

    // Still a useful log: what was asked and where it went.
    const [callback, me, dl] = lines.map((l) => JSON.parse(l));
    expect(callback.req.url).toBe('/auth/oidc/callback?code=[REDACTED]&state=[REDACTED]');
    expect(callback.req.query).toEqual({ code: '[REDACTED]', state: '[REDACTED]' });
    expect(callback.res.statusCode).toBe(302);
    expect(callback.res.headers.location).toBe('/login#[REDACTED]');
    expect(callback.res.headers['set-cookie']).toBe('[REDACTED]');
    expect(me.req.headers.authorization).toBe('[REDACTED]');
    expect(me.req.headers.cookie).toBe('[REDACTED]');
    expect(me.req.headers.referer).toBe('https://tax.example.test/reset?token=[REDACTED]');
    expect(dl.req.url).toBe('/api/dl/[REDACTED]');
  });

  it('control: pino-http defaults with the same redact paths leak (this test can see a leak)', async () => {
    const { app, lines } = captureApp();
    await sendSecretBearingRequests(app);
    expect(leaked(lines)).toEqual(
      expect.arrayContaining(['oidcCode', 'oidcState', 'ssoCode', 'resetToken', 'dlToken']),
    );
  });
});

describe('scrubUrl', () => {
  it('replaces query values and fragments, keeps paths and parameter names', () => {
    expect(scrubUrl('/a/b')).toBe('/a/b');
    expect(scrubUrl('/cb?code=x&state=y')).toBe('/cb?code=[REDACTED]&state=[REDACTED]');
    expect(scrubUrl('/login#sso_code=abc')).toBe('/login#[REDACTED]');
    expect(scrubUrl('https://h.test/r?token=t#f')).toBe(
      'https://h.test/r?token=[REDACTED]#[REDACTED]',
    );
    expect(scrubUrl('/x?eyJhbGciOiJIUzI1NiJ9.payload.sig')).toBe('/x?[REDACTED]');
    expect(scrubUrl('/api/dl/abc?x=1')).toBe('/api/dl/[REDACTED]?x=[REDACTED]');
  });
});

describe('client data in errors and file names', () => {
  it('drops the properties of an error that hold request or row data', () => {
    const logged = scrubErr({
      type: 'PostgresError',
      message: 'duplicate key value violates unique constraint "users_email_key"',
      code: '23505',
      detail: 'Key (email)=(someone@example.com) already exists.',
      where: 'COPY messages, line 3: "client text"',
      parameters: ['client text'],
      query: 'insert into messages',
      body: '{"content":"client text"}',
    }) as Record<string, unknown>;
    expect(JSON.stringify(logged)).not.toMatch(/client text|someone@example/);
    expect(logged).toMatchObject({ code: '23505', type: 'PostgresError' });
  });

  it('drops the served file name from the response log', () => {
    const out = requestLogSerializers.res({
      statusCode: 200,
      headers: { 'content-disposition': 'inline; filename="Smith_John_2023_1040.pdf"' },
    });
    expect(JSON.stringify(out)).not.toContain('Smith');
    expect((out.headers as Record<string, string>)['content-disposition']).toBe(
      'inline; filename=[REDACTED]',
    );
  });
});
