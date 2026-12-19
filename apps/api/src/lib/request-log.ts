// What the request log may record. No imports on purpose: logger.ts and app.ts
// use these, and request-log.test.ts builds a logger exactly like production's
// around a capturing stream without loading the env.
//
// Secrets that reach a request log in this app, and what removes each:
//   - Authorization (bearer access token), Cookie (vibe_at access token,
//     refresh cookie, vibe_auth_login_*), Set-Cookie: redacted by path.
//   - Location of the SSO callback: /login#sso_code=<one-time code> (turned
//     into an access + refresh pair by POST /api/auth/sso/exchange): the
//     fragment and query are scrubbed.
//   - Query strings: /auth/oidc/callback?code=&state=, and anything else a
//     URL carries: values are scrubbed from `url` and `query`.
//   - Referer: the reset page (/reset?token=) and any other page repeat their
//     URL in Referer on every API call: scrubbed like a URL.
//   - Signed deliverable links carry a bearer-capability token in the PATH
//     (/api/dl/:token); the DB stores only sha256(token), so the log must
//     not undo that.
//
// Client data that reaches a log, and what removes each:
//   - Content-Disposition names the file being served (a client document's
//     upload name, an archive's title): the name is dropped.
//   - Errors: body-parser attaches the raw request body, Postgres the failing
//     row (`detail`, `where`) and, with DB_DEBUG, every bound parameter.
//     scrubErr drops those properties from every logged error.

export const REDACTED = '[REDACTED]';

/** pino `redact` for every logger in the api (logger.ts). */
export const LOG_REDACT = {
  paths: [
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers["set-cookie"]',
    '*.password',
    '*.password_hash',
    '*.refresh_token',
    '*.access_token',
    '*.token_hash',
    '*.MASTER_KEY',
    '*.JWT_SECRET',
    '*.JWT_REFRESH_SECRET',
    '*.ANTHROPIC_API_KEY',
    '*.anthropic_api_key',
    '*.ciphertext',
  ],
  censor: REDACTED,
};

const SAFE_PARAM_NAME = /^[A-Za-z0-9_.\-[\]]{1,40}$/;

/**
 * A URL (path-only or absolute) with every query value and any fragment
 * replaced: `/cb?code=x&state=y#z` → `/cb?code=[REDACTED]&state=[REDACTED]#[REDACTED]`.
 * Parameter names stay (they say what was sent) unless they look like a value.
 * A signed-download path loses its token segment.
 */
export function scrubUrl(url: string): string {
  const hashAt = url.indexOf('#');
  let rest = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const fragment = hashAt >= 0 ? `#${REDACTED}` : '';
  let query = '';
  const q = rest.indexOf('?');
  if (q >= 0) {
    const names = rest
      .slice(q + 1)
      .split('&')
      .filter(Boolean)
      .map((pair) => {
        // `?<value>` with no `=` is all value.
        const eq = pair.indexOf('=');
        const name = eq >= 0 ? pair.slice(0, eq) : '';
        return SAFE_PARAM_NAME.test(name) ? `${name}=${REDACTED}` : REDACTED;
      });
    query = `?${names.join('&')}`;
    rest = rest.slice(0, q);
  }
  rest = rest.replace(/(\/api\/dl\/)[^/]+/, `$1${REDACTED}`);
  return rest + query + fragment;
}

type Headers = Record<string, unknown>;

/** Properties of a serialized error that can hold request or row data. */
const ERR_DATA_KEYS = ['body', 'detail', 'where', 'parameters', 'query', 'args', 'internalQuery'];

/** For pino's wrapErrorSerializer: the serialized error without its data. */
export function scrubErr<T>(err: T): T {
  if (!err || typeof err !== 'object') return err;
  const out = { ...(err as Record<string, unknown>) };
  for (const key of ERR_DATA_KEYS) delete out[key];
  return out as T;
}

function scrubDisposition(headers: Headers | undefined): Headers | undefined {
  const value = headers?.['content-disposition'];
  if (!headers || typeof value !== 'string') return headers;
  return {
    ...headers,
    'content-disposition': value.replace(/filename\*?=.*$/is, `filename=${REDACTED}`),
  };
}

function scrubHeader(headers: Headers | undefined, name: string): Headers | undefined {
  if (!headers || typeof headers[name] !== 'string') return headers;
  return { ...headers, [name]: scrubUrl(headers[name] as string) };
}

/**
 * pino-http serializers. pino-http hands these its already-serialized
 * objects (pino's std req/res serializers: url, query, params, headers /
 * statusCode, headers), so returning a modified copy is enough.
 */
export const requestLogSerializers = {
  req(req: Record<string, unknown>) {
    const out: Record<string, unknown> = { ...req };
    if (typeof out.url === 'string') out.url = scrubUrl(out.url);
    if (out.query && typeof out.query === 'object') {
      out.query = Object.fromEntries(Object.keys(out.query).map((k) => [k, REDACTED]));
    }
    if (out.params && typeof out.params === 'object') {
      out.params = Object.fromEntries(Object.keys(out.params).map((k) => [k, REDACTED]));
    }
    out.headers = scrubHeader(out.headers as Headers | undefined, 'referer');
    return out;
  },
  res(res: Record<string, unknown>) {
    const out: Record<string, unknown> = { ...res };
    out.headers = scrubDisposition(scrubHeader(out.headers as Headers | undefined, 'location'));
    return out;
  },
  err: scrubErr,
};
