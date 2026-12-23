# Local API and authentication boundary

## Current implementation boundary

This design is implemented as a draft, stacked feature branch. It is not selected by the hosted GitHub Pages application and is not yet connected to the React login screen or local storage adapter.

### Network boundary

- The Node HTTP listener binds to IPv4 `127.0.0.1` only.
- Requests must arrive from a loopback peer and use the exact `127.0.0.1:<port>` Host header.
- A supplied Origin must exactly match the server origin. POST requests require Origin. Cross-site Fetch Metadata is rejected.
- No wildcard CORS headers are emitted.
- JSON request bodies are capped at 16 KiB.

### First-run identity

- A random, one-time bootstrap token is generated when no local credential exists. A new token is issued on each runtime launch until the initial Administrator is created.
- The token is returned only to an explicit startup callback so the eventual launcher can write it to the local console. It must not be rendered into the browser page, URL, GitHub, logs uploaded to cloud storage, or diagnostic telemetry.
- Initial setup validates username, email, display name and a password of at least 12 characters.
- The first account receives the Administrator workspace role in the server-created user record; the client cannot select or elevate this role.
- Local credentials are stored in a separate SQLite database, not in the ProjectFlow business-data backup/export.

### Passwords and sessions

- PBKDF2-SHA-256 uses 600,000 iterations, a random 16-byte salt and a 256-bit derived key.
- Digest comparison is constant-time. Unknown usernames follow a dummy KDF path to reduce account-enumeration timing differences.
- Login attempts are limited to five per username per 60-second window.
- Sessions are held in server memory, expire after eight hours and are invalidated when the runtime stops.
- The session cookie is HttpOnly, SameSite=Strict and scoped to the local origin. A per-session CSRF token is required for authenticated state-changing requests.

### Authorization

- The authenticated user and memberships are loaded from the server-side ProjectFlow store.
- Any active role selected by a browser request must match a role actually assigned to that user.
- Project scope is evaluated from server-side memberships. A client-side preview flag is never treated as authority.
- Current collection GET routes filter projects, work items, risks, governance, lifecycle, milestones, users, employees, memberships, allocations and audit records by the relevant permission/scope.
- The first increment exposes read-only collection routes. Mutation routes and mutation-specific permission checks are deliberately not enabled yet.

## Required before local mode

1. Implement create/update/delete and multi-collection transaction routes with server-side field validation, project-scope checks, permission checks and audit records.
2. Implement Administrator-only local user and membership administration. Never return password salts or hashes to the browser.
3. Add the browser HTTP adapter for the full `ProjectFlowDataStore` contract and a local auth adapter using the cookie/CSRF flow.
4. Serve the built UI and API from the same local origin; ensure local-mode boot does not initialize Dexie as the primary store.
5. Test every route for unauthenticated access, cross-origin access, forged role headers, project scope, inactive users, CSRF, input validation and failure/rollback.
6. Preserve the separate credential DB and business DB through backup, migration, update and restore workflows. Do not upload either database to GitHub or OneDrive.
7. Complete Windows runtime compatibility checks under the organisation's endpoint controls. Do not bypass blocked execution paths.

## Non-goals in this increment

- No changes to the public Pages application or its Dexie persistence.
- No static account-directory JSON reuse for local credentials.
- No port forwarding, LAN access, external callback, telemetry or cloud API.
- No write API or automatic database activation.
- No runtime ZIP or release claim.
