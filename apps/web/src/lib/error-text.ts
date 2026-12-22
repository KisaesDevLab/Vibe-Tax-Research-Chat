// Plain sentences for failed requests. The server answers with a machine code
// (`{ error: 'spend_cap_exceeded' }`); no page may print that code. Add a code
// here when a person can act on knowing it; everything else falls back to the
// HTTP status, and then to the caller's own sentence.
import { ApiError } from './api';

const BY_CODE: Record<string, string> = {
  // sign-in
  invalid_credentials: 'The email address or password is incorrect.',
  too_many_login_attempts:
    'Too many failed sign-in attempts from this network. Wait 15 minutes and try again.',
  too_many_sso_attempts: 'Too many sign-in attempts. Wait 15 minutes and try again.',
  local_login_disabled: 'Password sign-in is disabled for this firm. Use single sign-on.',
  invalid_or_expired_code:
    'That sign-in link has expired or was already used. Please sign in again.',
  // chat
  read_only_role: 'Your account can view but not make changes. Ask an administrator for access.',
  spend_cap_exceeded:
    'The monthly spending limit for this account has been reached. Ask an administrator to raise it.',
  unknown_model: 'The AI model set for this chat is not available. Ask an administrator.',
  inactive_model: 'The AI model set for this chat is switched off. Ask an administrator.',
  model_override_not_allowed: 'Your account cannot choose a different AI model.',
};

function byStatus(status: number): string | null {
  if (status === 401) return 'Your session has ended. Please sign in again.';
  if (status === 403) return 'Your account is not allowed to do this.';
  if (status === 404) return 'This was not found. It may have been deleted.';
  if (status === 413) return 'That is too large to send.';
  if (status === 429) return 'Too many requests. Wait a few minutes and try again.';
  if (status >= 500) return 'The server had a problem. Try again in a minute.';
  return null;
}

export function describeError(
  err: unknown,
  fallback = 'Something went wrong. Please try again.',
): string {
  const code = err instanceof Error ? err.message : '';
  if (Object.hasOwn(BY_CODE, code)) return BY_CODE[code]!;
  if (err instanceof ApiError) return byStatus(err.status) ?? fallback;
  // fetch() rejects with a TypeError when no response arrived at all.
  if (err instanceof TypeError) return 'Could not reach the server. Check your connection.';
  return fallback;
}
