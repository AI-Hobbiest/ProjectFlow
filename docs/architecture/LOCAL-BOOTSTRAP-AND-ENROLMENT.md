# Local Bootstrap and Device Enrolment

## Decision

ProjectFlow has exactly one workspace Owner identity. A portable installation is not an Owner by default. Additional installations join an existing workspace through an Owner-authorised, single-user enrolment package.

SharePoint/OneDrive is a bootstrap and file-transfer location, not a live SQLite database server.

## SharePoint bootstrap repository

The Owner workstation publishes a versioned bootstrap snapshot containing:

- `projectflow.sqlite`: business data and the authoritative workspace/user/role records at snapshot time.
- `owner-profile.json`: the signed Owner identity profile.
- `owner-public.pem`: the public verification key.
- `bootstrap-manifest.json`: Owner-signed format/version, workspace ID, database byte length and SHA-256, Owner profile hash, and creation time.

Before publishing, the Owner snapshot publisher clears device-local keys, sync identities, trusted-device records, journals, receipts, conflicts and outbox/inbox state. Business records, user identities, workspace roles and audit history remain.

The repository MUST NOT contain:

- `security.sqlite` or any password hashes;
- the Owner private key;
- device private keys or device-key unlock secrets;
- active SQLite WAL/SHM files.

The database is an immutable bootstrap snapshot. A device copies it into its own local ProjectFlow data directory, validates its application ID and SQLite integrity, then opens only its local copy. It never opens the SharePoint copy in place. Subsequent changes travel through the existing encrypted, immutable delta-sync package protocol.

## First-run experience

1. The launcher checks whether this is an existing installation. Existing Data is preserved and startup continues without setup prompts.
2. On a new installation, the user selects the locally synchronised SharePoint ProjectFlow bootstrap folder once. The selected location is saved in local configuration.
3. ProjectFlow validates the manifest, hashes, Owner profile signature, workspace ID and SQLite integrity before copying anything.
4. The user imports an Owner-issued, single-user enrolment invitation. The invitation binds the workspace, existing user ID, username, assigned role, expiry and a unique nonce; it is signed by the Owner key.
5. The user creates a local device password. Only a local password verifier is stored in that installation's private credential database.
6. The runtime starts and the user signs in with the invited account. The installer does not create or promote an Owner.

## Owner-only operation

The one-time Owner workstation setup creates the Owner keypair and Owner account. Owner private-key material remains on the Owner's protected device and is never copied to SharePoint or ordinary installations.

The Owner creates enrolment invitations only for users already present in the workspace database. The invitation role must match the current workspace assignment and must never include the reserved Administrator role for a non-Owner. Revocation and role changes continue to be authoritative workspace changes propagated by sync.

## Safety and recovery rules

- Never overwrite an existing local business database during bootstrap.
- Never overwrite an existing credential database, Owner key, device identity or sync identity.
- An incomplete or invalid bootstrap is rejected before the active local database is changed.
- Bootstrap uses a temporary file, validates the completed copy, then atomically renames it into place.
- If SharePoint is unavailable after successful bootstrap, the local application remains usable and queues changes for later sync.
- A failed first run can be retried without deleting the user's Data folder.
- Patches update App only. They do not replace Data, Runtime, local credentials, or the saved bootstrap location.

## Acceptance criteria

- A new Owner installation provisions the single Owner identity once.
- A second installation cannot create an Owner and can only enrol a pre-existing user with a valid Owner-signed invitation.
- Two installations use separate local SQLite files copied from the same bootstrap snapshot.
- A corrupt, stale-format, wrong-workspace or tampered bootstrap is rejected without changing local data.
- Existing installations skip bootstrap and preserve all data and identities.
- SharePoint outage does not block startup after successful bootstrap.
- Existing encrypted delta-sync, RBAC, audit history, local backups and patch rollback remain intact.
