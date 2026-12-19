// Phase 1 — health endpoints. /api/health is cheap; /api/health/deep pings db + redis.
import { logger } from '../lib/logger.js';
import { Router } from 'express';
import { getDb } from '@vibe/db';
import { sql } from 'drizzle-orm';
import { pingRedis } from '../lib/redis.js';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    // Build provenance baked in by the Dockerfile (release.yml build-args);
    // 'dev' outside a released image.
    version: process.env.APP_VERSION ?? 'dev',
    git_sha: process.env.GIT_SHA ?? 'unknown',
    build_date: process.env.BUILD_DATE ?? 'unknown',
  });
});

healthRouter.get('/deep', async (_req, res) => {
  const checks: Record<string, { ok: boolean; latency_ms?: number; error?: string }> = {};

  // DB check
  const dbStart = Date.now();
  try {
    await getDb().execute(sql`SELECT 1`);
    checks.db = { ok: true, latency_ms: Date.now() - dbStart };
  } catch (err) {
    // No driver message: it names hosts, ports and database users, and this
    // route needs no sign-in.
    logger.warn({ err }, 'health: database check failed');
    checks.db = { ok: false, error: 'unreachable' };
  }

  // Redis check
  const redisStart = Date.now();
  try {
    const ok = await pingRedis();
    checks.redis = { ok, latency_ms: Date.now() - redisStart };
  } catch (err) {
    logger.warn({ err }, 'health: redis check failed');
    checks.redis = { ok: false, error: 'unreachable' };
  }

  const allOk = Object.values(checks).every((c) => c.ok);
  res.status(allOk ? 200 : 503).json({ status: allOk ? 'ok' : 'degraded', checks });
});
