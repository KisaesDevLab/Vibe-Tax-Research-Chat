// Phase 1 — Pino logger with redaction. Never log secrets.
import pino from 'pino';
import { env } from '../config/env.js';
import { LOG_REDACT } from './request-log.js';

export const logger = pino({
  level: env.LOG_LEVEL,
  // What may not be logged, and why: request-log.ts.
  redact: LOG_REDACT,
  // pino-pretty is opt-in (enable with PRETTY_LOGS=1) so the default startup
  // doesn't crash if the transport package isn't installed.
  transport:
    env.NODE_ENV === 'development' && process.env.PRETTY_LOGS === '1'
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } }
      : undefined,
});
