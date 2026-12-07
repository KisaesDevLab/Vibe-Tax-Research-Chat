#!/usr/bin/env node
// The web image's access log must not record secrets carried in URLs: the
// reset page (/reset?token=), the single sign-on callback (?code=&state=), the
// signed download links (/api/dl/<token>), and those URLs repeated in Referer.
// Runs the nginx image apps/web/Dockerfile serves with, using
// apps/web/nginx.conf, sends those requests, and checks every captured
// access-log line.
//
//   pnpm test:nginx-logs                 (needs Docker)
//
//   NGINX_LOG_TEST_CONF=<path>   check another config file (e.g. a previous
//                                version, to see it fail)

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const IMAGE = 'nginx:1.27-alpine'; // apps/web/Dockerfile runtime stage
const CONF = path.resolve(process.env.NGINX_LOG_TEST_CONF ?? path.join(ROOT, 'apps/web/nginx.conf'));

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secret = (label) => `${label}-${randomBytes(12).toString('hex')}`;

const resetToken = secret('reset');
const code = secret('code');
const state = secret('state');
const dlToken = secret('dl');
const secrets = [resetToken, code, state, dlToken];

// The config proxies to `api`; nothing answers there, which only matters to
// the error log.
const name = `tax-nginx-log-${randomBytes(4).toString('hex')}`;
try {
  docker(
    'run', '-d', '--name', name, '--add-host', 'api:127.0.0.1', '-p', '127.0.0.1::80',
    '-v', `${CONF}:/etc/nginx/conf.d/default.conf:ro`,
    IMAGE,
  );
  const port = docker('port', name, '80/tcp').trim().split('\n')[0].split(':').pop();
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (await fetch(base + '/').then(() => true, () => false)) break;
    if (i > 100) throw new Error(`nginx did not answer: ${docker('logs', name)}`);
    await sleep(100);
  }

  const resetUrl = `${base}/reset?token=${resetToken}`;
  const requests = [
    [resetUrl, {}],
    [`${base}/assets/index.js`, { referer: resetUrl }],
    [`${base}/api/auth/password/reset`, { referer: resetUrl }],
    [`${base}/auth/oidc/callback?code=${code}&state=${state}`, {}],
    [`${base}/api/dl/${dlToken}`, {}],
  ];
  for (const [url, headers] of requests) await fetch(url, { headers, redirect: 'manual' }).then((r) => r.arrayBuffer());
  await sleep(300);

  // nginx:alpine sends the access log to stdout and the error log to stderr.
  const access = execFileSync('docker', ['logs', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const lines = access.split('\n').filter((l) => l.includes('"GET '));
  assert.ok(lines.length >= requests.length, `expected an access-log line per request, got:\n${access}`);
  for (const line of lines) {
    for (const s of secrets) assert.ok(!line.includes(s), `access log leaks ${s.split('-')[0]}:\n${line}`);
    assert.ok(!/[?&](token|code|state)=/.test(line), `access log keeps a query string:\n${line}`);
  }
  // Still a useful log: every request is there, by path, and so is the referer.
  for (const p of ['/reset', '/assets/index.js', '/auth/oidc/callback', '/api/dl/[REDACTED]']) {
    assert.ok(lines.some((l) => l.includes(`"GET ${p} `)), `no access-log line for ${p}:\n${lines.join('\n')}`);
  }
  assert.ok(lines.some((l) => l.includes('/reset"')), `the referer (without its query) is still logged:\n${lines.join('\n')}`);
  console.log(`ok   ${path.basename(CONF)}: ${lines.length} access-log lines, no token, code, state or download token`);
} catch (err) {
  console.error(`FAIL ${path.basename(CONF)}: ${err.message}`);
  process.exitCode = 1;
} finally {
  try { docker('rm', '-f', name); } catch { /* already gone */ }
}
