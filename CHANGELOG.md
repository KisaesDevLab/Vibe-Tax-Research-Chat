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

## [0.13.0] - 2026-12-22

No database migration (PR #18).

### Fixed

- A question is no longer lost when it cannot be sent. An expired session is renewed and the
  question sent; a refusal (spending limit, switched-off model, view-only account) shows the reason
  and keeps the text.
- View-only accounts no longer see buttons that do nothing; the page says the account is view-only.
- Sign-in: only failed attempts count towards the 5-in-15-minutes limit, and errors are sentences
  instead of codes.
- Files the assistant cannot read (photos, scans, password-protected files) are marked on the chat,
  and so are files it sees only part of. The full text of a file is now sent whenever it fits; before,
  a short summary replaced it after the first question.
- The assistant no longer points users to the Planning module when it is switched off.
- A chat renamed during its first answer keeps that name.
- `can_override_model` is enforced by the API.

### Added

- Rename and delete for your own chats. Removing an attachment and sending a follow-up ask first.
- Admin → Settings: mask SSN / EIN / account numbers in chats, and delete chats unused for a set
  number of days (never chats opened from a plan). Masking is on for new installs and stays off
  on existing ones until turned on; retention is off.
- The file picker offers Excel, OpenDocument spreadsheets, CSV and TSV.

### Changed

- Attached files cost more to ask about: their full text goes with each question instead of a
  summary (up to 60,000 characters per file and 180,000 per chat).

### Removed

- Settings that never had any effect: `compliance_banner_enabled`, `hide_unverified_citations`,
  `show_skills_panel`, `haiku_fallback_routing`. Photos are no longer offered in the file picker.

## [0.12.0] - 2026-12-19

### Added

- Admin → Settings → Web research budget: the searches and page fetches a model may make in
  one turn can be set per model, up to 100 (PR #15).
- The Stop button cancels the turn on the server (`POST /api/chats/:id/messages/stop`); the
  text, pages and cost so far are kept (PR #15).

### Changed

- **The `viewer` role is read-only.** Every change to chats, clients, archives and plans
  answers `403 read_only_role` for a viewer; strategy suggestions still load. The web app does
  not hide the controls yet (PR #16, #17).
- Client documents are masked for phone numbers, email addresses, labelled birth dates,
  addresses and the client's known names as well as identifiers. A masked address keeps its
  state. Documents ingested earlier keep their old text until re-ingested. Masking is pattern
  based and best-effort: a name that is not on the client record passes through, and prompts
  no longer call the text free of personal data (PR #16, #17).
- Archiving masks every detected identifier unless the reviewer keeps it (PR #16).
- Page fetches are priced at 0 and searches are counted (migration 0025) (PR #15).

### Fixed

- Web research: searches and fetches were not counted, pages were not recorded, citations
  never showed as verified and failed fetches were silent. A turn Anthropic pauses is now
  resumed, and links from earlier answers can be opened in a follow-up (PR #15).
- A turn that fails, is cut short or is stopped keeps its text, pages and cost (PR #15).
- A background tab is no longer signed out by a passing network error (PR #17).

### Security

- Logs no longer hold chat titles, file names, email addresses, request bodies, browser error
  text or database row data (PR #16).
- The question is masked for identifiers and known client names before it is sent to the
  embeddings service, inside both retrieval functions, and embeddings obey the kill switch.
  A surname on its own in a typed question is not masked (PR #16, #17).
- A deliverable and its public link are reachable only through its own plan (PR #16).
- Disabling, deleting or re-roling a user ends their sessions at once (PR #16).
- The web app forgets what it loaded when a session ends and never loads an image from an
  answer; nginx restricts images and outbound calls to this site; `/api` responses are
  `no-store` (PR #16).
- The first-run restore status answers only for a restore that page started, and never
  returns database tool output (PR #16, #17).
- Deleting a chat removes its files; leftover backup dumps are removed at startup (PR #16).
- Search queries stored in an archive are masked for identifiers (PR #15).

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
