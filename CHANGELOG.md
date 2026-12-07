# Changelog

## [Unreleased]

### Added

- Wide scaffolding pass across all 29 v1 phases: monorepo skeleton, tests, Docker config,
  schema, route handlers, docs.
- **Functional pass**: appliance now boots end-to-end. Postgres + Redis come up via Docker;
  `pnpm db:migrate` + `pnpm db:seed` populate 18 tables and the model registry; the API
  serves `/api/health/deep`, `/api/auth/login`, `/api/auth/me`, `/api/admin/*`, and
  `/api/chats/:id/messages` (SSE) end-to-end.
- Initial Drizzle migration (`packages/db/drizzle/0000_initial.sql`).
- Real Anthropic SDK calls (no fake shims) for chat streaming and skill upload.
- Workers: `chat-title` (Haiku 4.5 auto-titler), `attachment-summarize` (Haiku 4.5 doc
  summary), `usage-rollup` (UPSERT `usage_daily` from `usage_events`), `skills-sync`
  (nightly dry-run cron).
- Spend cap enforcement: `POST /chats/:id/messages` returns 402 when the chat owner has
  exceeded `monthly_spend_cap_usd`.
- Authorities + compliance sidecar parsers wired into the message-persist path; verified
  authorities cross-referenced against `primary_source_consultations` for ✓/✗ chips.
- 46 tests across 4 packages, all green; full typecheck clean; web bundle builds.

## [0.11.5] - 2026-12-07

### Changed

- Single sign-on: `@kisaesdevlab/vibe-auth` upgraded to 1.0.30 (api and web). When the identity
  provider does not answer, "Sign in with …" now returns to the login page with
  `?vibe_auth_error=idp_unreachable` and the page says single sign-on is unavailable (it answered
  503 before); the page never starts sign-in by itself, so it cannot loop. The callback's token
  exchange, JWKS and userinfo calls wait `VIBE_OIDC_TIMEOUT_MS` (default 15 s) and retry once
  when there was no answer; a slow or unreachable provider fails with `idp_timeout` /
  `idp_unreachable` instead of `token_invalid` (PR #14).

### Security

- The api request log no longer records the SSO hand-off (`Location: /login#sso_code=…`, a
  one-time code exchangeable for an access + refresh pair), query values such as the OIDC
  callback's `code` / `state`, a reset token carried in `Referer`, or the `/api/dl/` token in
  `params`. The web image's nginx access log no longer records query strings (reset tokens, the
  callback's code) or the `/api/dl/` token. Both are covered by tests that capture real log
  lines (PR #14).

## [0.11.4] - 2026-12-07

### Changed

- Single sign-on: `@kisaesdevlab/vibe-auth` upgraded to 1.0.28 (api and web). The OIDC
  start sets a per-sign-in cookie that the callback requires, so a sign-in completes only in
  the browser that began it (login CSRF); `return_to` refuses control characters and
  backslashes (open-redirect fix); role-sync refusals (break-glass row, last admin) are
  audited by the package with their reason. Start and callback must be on the same host.
- Docker: every `node:24-alpine` stage (api, web, authority-mcp) is pinned to
  `node:24-alpine3.22`. The floating tag moved to Alpine 3.25, which has no
  `postgresql16-client`, and the api image stopped building (PR #13).

### Fixed

- Settings > Test connection no longer signs the admin out: the session adapter implements
  `rebindIdentity`, so authentik's back-channel logout for the replaced session is held
  during the test and the session moves to the new IdP session (D34).
