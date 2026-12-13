# ADR 0006 — Accounts, login providers and explicit sync

- **Status:** accepted
- **Date:** 2026-12-08
- **Deciders:** Project Pocket team (2 people)

## Context

Milestone 2 connects the local-first extension to a self-hosted server. Several users share one
server, so every user must see only their own pages. The team wanted a self-contained default
(nothing else to install) and also compatibility with an identity provider (Keycloak) and a
directory (LDAP), because the server runs next to other services on a home server and the course
asks for realistic authentication. Saving a page must keep working offline and without an account
(ADR 0002).

## Decision

### 1. Local accounts by default, Keycloak or LDAP by configuration

`POCKET_AUTH_PROVIDER` selects `keycloak` (default) or `ldap`. Without Keycloak settings Pocket runs
on its own accounts only.

- **Local accounts:** username plus password, Argon2id hashes. Login returns a random token
  (`pkt_…`); only its SHA-256 hash is stored, with an expiry.
- **Keycloak (OpenID Connect):** the user logs in on Keycloak's page (authorization code with PKCE,
  no client secret). The backend only verifies the signed access token: signature (RS256 only),
  issuer, expiry, and that it was issued for the Pocket client. The user row is created on first use.
- **LDAP:** the backend searches the user with a service account and checks the password with a
  second bind. In LDAP mode local accounts and registration are off, so nobody can claim a name that
  exists in the directory. The result is the same `pkt_…` token as for a local login.
- **Never linked automatically:** an external user is identified by (issuer, subject), a local user
  by username. A matching name does not merge them; that would allow account takeover.

Both clients use the same `Authorization: Bearer` header; `get_current_user` hides the difference.

### 2. Sync is explicit, one page at a time, newest edit wins

The user clicks "Sync now"; the background worker uploads each unsynced page with
`POST /api/items` and marks it `synced` at once. The server keeps one item per (user, URL) and
accepts an upload only if its `updatedAt` is newer. Consequences: a stopped sync loses nothing, a
retry is harmless, two browsers cannot create duplicates. A page edited during its upload stays
unsynced (`setSyncState` compares `updatedAt`, which therefore always increases). Logging out resets
all pages to "not synced", because the next login may be another server or account. Deletions were
not synced at first; they are since #19 (see ADR 0012: `DELETE /api/items/{id}` and tombstones).

**Addendum 2026-12-08 (#18): automatic sync.** Sync is no longer only a button. While connected and
with the setting "Sync automatically" on (default on), the background worker starts `runSync()`
about 3 seconds after a page was saved or edited (the delay restarts on every change, so five quick
saves give one run; if pages change during a run, the run is repeated up to 3 times) and every 15
minutes through `browser.alarms` (new permission `alarms`). It is still safe for the reasons above:
upload is per page, the newest edit wins, a stopped run loses nothing and a repeat is harmless.
Saving never waits for the sync and never fails because of it; offline, logged out or switched
off, nothing is attempted. An automatic run never opens a login window: an expired login ends the
run and the popup shows it. The trigger is a storage listener (not a call in the save flow) so that
saves and popup edits are covered by one rule.

### 3. Long-lived logins in the clients

A Keycloak refresh token dies with Keycloak's session (30 idle minutes), which logged the extension
out between two syncs. The clients ask for `offline_access` and revoke the token on logout. The
logout always forgets the login locally first and tells the server best effort with a timeout.

### 4. The API contract is checked from both sides

`packages/shared/src/api-contract.json` is generated from the backend's OpenAPI document. A pytest
test fails if the backend drifts from it, a Vitest test fails if the TypeScript types do.

## Consequences

**Positive**

- The default setup needs nothing besides Docker; Keycloak and LDAP are optional layers.
- The backend never sees Keycloak passwords; local and LDAP tokens can be revoked server-side.
- A failed or interrupted sync never loses data; users are isolated by construction (every query
  filters by `user_id`).
- Integration tests run real Keycloak and LDAP servers (`make integration-test`).

**Negative / trade-offs**

- With LDAP the password passes through the backend (used for the bind, never stored or logged).
- Login names with LDAP filter characters are refused outright, because some servers read even an
  escaped `*` as a wildcard (found by the integration test).
- Newest-edit-wins uses the clients' clocks; two devices with wrong clocks could overwrite each
  other's newer edit.
- A deleted page stays on the server until the next sync sends its deletion (ADR 0012).
- The browser extension needs an extra permission (`identity`) and one host permission per server
  address, requested at connect time; Firefox gives every installation its own origin, which must
  be allowed in Keycloak by hand.

## Alternatives considered

- **Keycloak only** — simplest backend, but every installation and test would need a Keycloak;
  rejected.
- **LDAP bind directly as the only external option** — rejected for web login: it would expose
  directory passwords to a third client; Keycloak can federate LDAP for that case.
- **JWTs signed by Pocket instead of stored token hashes** — needs a secret and cannot be revoked
  easily; rejected.
- **Cookie sessions for the web app** — better against script injection, but needs CSRF protection
  and a second login path next to the extension's tokens; the web app uses the same bearer token in
  `localStorage` (trade-off documented in `apps/web/src/session.ts`).
- **Automatic background sync** — more convenient, but conflicts with "sync is an explicit user
  action" for M2; planned as issue #18.
- **Two-way sync with conflict dialogs** — not needed while the web app cannot edit; later.

## Addendum 2026-12-08: Web origins `*`

Firefox gives every extension installation a random `moz-extension://<uuid>` origin, which Keycloak
refuses with "Invalid origin" unless an admin lists it under **Web origins**. A per-user entry does
not scale, so the realm files set `webOrigins` to `["*"]` (issue #41). Chrome's origin is stable
(fixed manifest key), but one value for both browsers is simpler.

- **Trade-off:** Keycloak no longer checks the `Origin` of token requests. The client stays public
  with PKCE (`S256`) and exact redirect addresses, so a foreign page cannot redeem a code without
  the verifier that only the login's own page holds.
- **Rejected:** a second Keycloak client only for the extension (keeps the web app strict, but the
  backend would need two client ids, `/api/auth/config` and the API contract would change); one
  manual entry per Firefox installation (safest, but an admin step for every user).
- A stricter setup remains possible by listing origins by hand; `docs/DEPLOYMENT.md` says how.
