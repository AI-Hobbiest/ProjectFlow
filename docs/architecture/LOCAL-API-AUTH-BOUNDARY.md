# Local API and single-Owner identity boundary

## Identity rule

ProjectFlow local mode has exactly one Owner. The Owner is the only local identity allowed to hold the Administrator capability. This is a fixed system invariant, not a configurable workspace role.

- The Owner account is provisioned offline through `scripts/projectflow-owner.mjs`.
- There is no first-run Administrator setup screen and no HTTP endpoint that creates or promotes an Administrator.
- The Owner's immutable user ID and public-key fingerprint are stored in the private credential database.
- No other user may be assigned the Administrator role. A non-owner record containing that role blocks local API startup.
- The Owner cannot be deactivated, deleted, demoted or transferred through normal account-management operations.
- Future user-management endpoints must reject Administrator assignment and must not permit changes to the Owner identity.

The owner keypair is the ownership proof. It is not derived from an email address, username or whoever happens to launch ProjectFlow.

## Owner setup ceremony

Run these steps yourself, from your own Windows account, before starting the ProjectFlow API. Do not let another user perform the provisioning step.

1. Generate the Owner keypair:

   ```powershell
   npm run local:owner:keygen
   ```

   The default key directory is under `%LOCALAPPDATA%\ProjectFlow\Owner`. The private key is stored separately from the application and data folders. Keep it protected and do not place it in GitHub, OneDrive, a shared folder or the runtime ZIP.

2. Provision the single Owner account:

   ```powershell
   npm run local:owner:provision -- --data-dir "C:\ProjectFlow\data"
   ```

   Replace the example data path with the local ProjectFlow data directory. The utility verifies that the public and private Ed25519 keys match, prompts for your Owner profile and password, and writes your account to the business database plus the private credential database. Password entry is hidden in the terminal.

3. Start ProjectFlow. The API checks the Owner record and refuses to start if the Owner is missing/inactive or if any other user record contains Administrator.

The business database uses `projectflow.sqlite`; the separate credential database uses `security.sqlite` in the supplied data directory. Keep this directory local and outside OneDrive. The Owner key directory is also local and outside the repository.

The keypair should be backed up securely under your control. Do not share the private key. A future owner recovery utility can use it; until then, do not lose it. If the private key or password is lost, stop and use the approved recovery process rather than creating a replacement Administrator.

## Network boundary

- The Node HTTP listener binds to IPv4 `127.0.0.1` only.
- Requests must arrive from a loopback peer and use the exact `127.0.0.1:<port>` Host header.
- A supplied Origin must exactly match the server origin. POST requests require Origin. Cross-site Fetch Metadata is rejected.
- No wildcard CORS headers are emitted.
- JSON request bodies are capped at 16 KiB.

## Runtime instance protection

- A lock file is created exclusively before starting the API. It prevents a second ProjectFlow process from opening the same runtime data.
- The lock includes the process ID, start time and a random ownership nonce.
- A stale lock is never deleted automatically. The operator must verify that the recorded process has stopped before removing it.

## Passwords and sessions

- PBKDF2-SHA-256 uses 600,000 iterations, a random 16-byte salt and a 256-bit derived key.
- Digest comparison is constant-time. Unknown usernames follow a dummy KDF path to reduce username-enumeration timing differences.
- Login attempts are limited to five per username per 60-second window.
- Sessions are held in server memory, expire after eight hours and are invalidated when the runtime stops.
- The session cookie is HttpOnly, SameSite=Strict and scoped to the local origin. A per-session CSRF token is required for authenticated state-changing requests.

## Authorization

- The authenticated user and memberships are loaded from the server-side ProjectFlow store.
- The immutable Owner ID, not the client-supplied role, grants the Administrator capability.
- A selected role must be assigned to the authenticated user. A client preview flag is never treated as authority.
- Current collection GET routes filter projects, work items, risks, governance, lifecycle, milestones, users, employees, memberships, resource allocations and audit records by the relevant read permission/scope.
- Collection routes are read-only in this increment. Mutation routes and mutation-specific permission checks are deliberately not enabled yet.

## Required before local mode

1. Implement create/update/delete and multi-collection transaction routes with server-side field validation, project-scope checks, permission checks and audit records.
2. Implement local user and membership administration for the Owner only. Never permit another account to receive Administrator and never return password salts or hashes to the browser.
3. Add the browser HTTP adapter for the full `ProjectFlowDataStore` contract and a local auth adapter using the cookie/CSRF flow.
4. Serve the built UI and API from the same local origin; ensure local-mode boot does not initialize Dexie as the primary store.
5. Test every route for unauthenticated access, cross-origin access, forged role headers, Owner invariants, project scope, inactive users, CSRF, input validation and failure/rollback.
6. Preserve the separate credential DB, business DB and runtime lock through backup, migration, update and restore workflows. Do not upload either database or the private key to GitHub or OneDrive.
7. Complete Windows runtime compatibility checks under the organisation's endpoint controls. Do not bypass blocked execution paths.

## Non-goals in this increment

- No changes to the public Pages application or its Dexie persistence.
- No static account-directory JSON reuse for local credentials.
- No port forwarding, LAN access, external callback, telemetry or cloud API.
- No write API or automatic database activation.
- No runtime ZIP or release claim.
