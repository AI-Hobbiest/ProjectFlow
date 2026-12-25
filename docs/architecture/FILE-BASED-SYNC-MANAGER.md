# ProjectFlow File-Based Sync Manager

## 1. Purpose and scope

ProjectFlow will support multi-installation synchronisation without a hosted application, API service, Windows service or cloud database. The existing Microsoft OneDrive sync client is the transport for a SharePoint/OneDrive shared folder. ProjectFlow owns the synchronisation protocol and local application of changes; OneDrive owns file transfer.

The same protocol is used by:
- the corporate ProjectFlow environment, whose hub is an IT-approved corporate SharePoint library; and
- the isolated personal ProjectFlow environment, whose hub may be a separate OneDrive Personal folder.

The two environments must never share account directories, hub identifiers, encryption keys, signing trust, databases or sync folders.

## 2. Storage topology

### 2.1 Per-installation database

Each ProjectFlow installation has one local SQLite database containing the application's business collections, account profile records, workspace/project role assignments and synchronisation metadata. The active SQLite file is never opened directly from a SharePoint or OneDrive-synchronised directory.

The existing 11 business collections remain the baseline: projects, lifecycle, milestones, workItems, risks, governance, audit, users, memberships, employees and resourceAllocations. Sync outbox/inbox, event receipts, device registrations, conflicts and tombstones must be added through versioned schema migrations in the same database. Credentials and private keys must be protected separately within the same installation's security boundary and must never be exported in sync packages or ordinary business backups.

### 2.2 Shared file hub

The SharePoint/OneDrive folder is a file exchange location, not a database engine and not a hosted service. OneDrive's existing sync client makes the approved library available as a local folder on each installation.

The hub contains immutable files:
- encrypted event packages published by installations;
- signed account, role and device-trust changes;
- acknowledgements and rejection receipts;
- conflict references and recovery snapshots.

A sender writes each package under a unique name using a temporary-file-then-rename pattern where supported. A package is immutable after publication. No installation updates a shared central SQLite file, and no two installations write the same event filename.

### 2.3 Deployment modes

**Portable local runtime**
- Uses one local SQLite file in the ProjectFlow data directory, outside OneDrive.
- Sync Manager reads and writes the locally synchronised SharePoint/OneDrive folder.
- It can run while the main ProjectFlow screen is closed, but only while the user-level Sync Manager process remains running.
- No Windows service, API or elevated privileges are introduced.

**GitHub Pages browser runtime**
- GitHub stores application source and static assets only. A live writable SQLite database is not committed to the repository or served as a shared database.
- The browser runtime must open a user-selected local SQLite file through a supported browser file-access capability, subject to explicit user permission and browser support.
- Where persistent directory access is unavailable, use the manual package workflow.
- Browser background timers may be throttled and stop when the page closes. The 120-second interval is best-effort while the page is active, not a background execution guarantee.

## 3. Synchronisation modes

1. **Automatic folder mode:** if the approved OneDrive sync client is present and the shared hub folder is locally available, Sync Manager scans and processes the folder every 120 seconds while running. It also runs on startup, manual request, connectivity restoration and detected file changes.
2. **Manual package mode:** a user can export/download an encrypted outgoing package, transfer it through the SharePoint website or another approved file-transfer path, then upload/select incoming package files in ProjectFlow. The same validation and apply path is used.
3. **Offline/local-only mode:** the application remains usable subject to local account-authorisation freshness policy. Outgoing changes remain queued in SQLite. Nothing is discarded solely because sync is unavailable.

The scheduler is a user-level component. It does not install a Windows service and cannot run after its owning process or browser page has closed.

## 4. Package protocol

Version 1 packages use:
- AES-256-GCM authenticated encryption for the payload;
- ECDSA P-256 with SHA-256 signatures for package authenticity and integrity;
- a 96-bit random GCM IV and authenticated header;
- unique package ID, hub ID, source device ID, per-device package sequence, key IDs and UTC creation time;
- a strict 10 MB package limit and a maximum event count per package.

The package header exposes only routing and cryptographic metadata. Event data is encrypted. The codec verifies the sender signature before attempting decryption and checks that the decrypted hub/device identifiers match the signed header.

The current protocol codec accepts encryption and signing keys supplied by a trusted key-management layer. Key generation, OS-protected private-key storage, owner/device enrolment, recipient key wrapping, key rotation, recovery and revocation are separate implementation gates. Do not ship real corporate data until these are completed and reviewed.

Password material, password hashes, salts, private keys, credentials, access tokens and secret keys are expressly forbidden in sync event records. Credential creation/reset uses a separate enrolment flow and never places credentials in ordinary sync packages.

## 5. Event application and conflict policy

Every local business mutation must create a durable outbox event in the same SQLite transaction as the business record change. Events include a unique event ID, source device, actor, monotonic device sequence, entity type/id, operation, base revision, next revision and the resulting record (or a tombstone for deletion).

Incoming packages are processed transactionally:
1. validate package size and schema;
2. resolve and verify the signer against the locally trusted device registry;
3. decrypt and validate hub, device, sequence and event metadata;
4. reject duplicate/replayed events using durable event receipts and sequence tracking;
5. verify the actor's signed grant and effective scope for the operation;
6. compare the event base revision with the local record revision;
7. apply eligible changes, record receipts and create conflicts where a safe merge is not possible;
8. commit all accepted changes and receipts atomically;
9. create an acknowledgement/rejection package.

No blind last-write-wins rule is allowed for project fields, risks, health, finance, approvals or governance. A revision mismatch creates a conflict unless a field-level merge can be proven safe. Deletes use tombstones so they cannot be silently resurrected by delayed updates.

## 6. Identity and delegated RBAC

Owner is a non-assignable system principal, not a selectable workspace role. There is one Owner authority per hub. Normal users cannot create, transfer, disable or promote an Owner.

Client Partner, Delivery Partner and PMO may create individual users and submit bulk user batches within their delegated scope. They cannot grant workspace-level authority, create an Owner, disable users globally or reset another user's credentials unless an explicit permission is later approved. Bulk import requires template validation, duplicate detection, a row-level preview and transactional commit. Credentials are provisioned through a separate secure activation/reset flow.

The full User Management dropdown/directory is Owner-only. Ordinary users and delegated account creators use dedicated, scoped actions. All users can see their own sync status; Owner receives extended device, acknowledgement, conflict and audit information.

Role definitions and permission mappings remain versioned application policy. User role assignments and project memberships are local database records replicated as signed, authorised events. A role name in an incoming payload is not itself proof of authority.

## 7. Sync status and observability

The normal user view shows sync mode, connectivity/folder availability, last successful local processing time, pending outgoing/incoming counts, last error and a manual Sync Now action.

The Owner view additionally shows known installations, last received/applied acknowledgement, account/RBAC propagation, stale installations, rejected packages, conflicts and audit history.

Status distinguishes:
- queued locally;
- written to the local sync folder;
- observed/downloaded by another installation;
- validated and applied by another installation.

A local file write is not proof of cloud upload or peer receipt. Without a SharePoint API, OneDrive's client state is not treated as a definitive remote acknowledgement.

## 8. Offline revocation and freshness

An offline installation cannot learn about a new account disablement or role revocation until it receives the relevant signed update. The product must display the last applied account/RBAC sequence and enforce a configurable maximum authorisation age for sensitive operations. The corporate policy owner must choose that age. No design may claim instantaneous revocation on an offline device.

## 9. Implementation increments and release gates

1. Shared encrypted package codec and 120-second user-level scheduler.
2. Versioned SQLite schema for outbox, inbox, receipts, device registry, role grants and conflicts.
3. Local mutation capture and immutable package publication.
4. Manual package download/export and upload/import UI.
5. Automatic OneDrive folder discovery/polling and peer acknowledgements.
6. Owner/device trust and key lifecycle, including recovery and rotation.
7. Delegated account creation, bulk import, user UI visibility and account activation.
8. Conflict resolution UI, two-installation integration tests, offline/revocation tests and recovery/rollback tests.
9. Browser SQLite file integration for GitHub Pages and local runtime, with browser compatibility and persistence tests.

The first increment is infrastructure only. It does not activate sync, change the deployed GitHub Pages storage engine, provision accounts, enable encryption for the live database or claim the full multi-device workflow is ready.

## 10. Current implementation status in the SQLite migration branch

The following foundations are now present:

- The versioned encrypted package codec and 120-second user-level scheduler are implemented with unit tests.
- Shared ProjectFlow SQLite schema v3 is used by Node and browser adapters. It includes the outbox, event receipts, revision/tombstone state, conflicts, trusted-device records, sync metadata, migration ledger and device-local credentials.
- The hosted/browser adapter opens a user-selected local `.sqlite` file using SQL.js and File System Access API. The local Node adapter opens its own local SQLite file.
- Both SQLite adapters implement the same 11-collection data contract, device-local credential contract and sync-journal contract.
- Business collection writes and transactions capture local outbox changes in the same SQLite transaction as the business rows when a hub/device/actor identity is configured. Existing rows are snapshotted during first identity configuration.
- Both adapters support incoming-event revision checks, durable receipts/replay detection, record state, conflicts and trusted-device registration/revocation.
- Password hashes and salts live in a separate SQLite credential table outside the syncable collection inventory. They are not included in ordinary business-data event packages.
- The React application now uses a single active SQLite provider for its business reads/writes and SQLite-based login. A startup gate requires a database file before the user can log in.
- The first-use gate copies the existing Dexie v5 collection data into SQLite in one transaction, checks record counts and SQLite integrity, and leaves Dexie untouched as a rollback source.
- The public account JSON is no longer fetched by the sign-in path. It is now an explicit one-time migration file. User profiles and role assignments live in SQLite; local password enrolment is per installation.

The following remain outstanding before ProjectFlow can claim working multi-device sync:

- Atomic application of every event in one encrypted package (including all receipts and conflicts) across the complete package.
- A folder-hub adapter for the locally synchronised SharePoint/OneDrive folder, with immutable package publication, discovery and acknowledgements. Browser and Node versions must use the same hub layout.
- A sync coordinator that connects the SQLite outbox to the existing package codec and scheduler.
- Device key generation/enrolment, protected private-key storage, encryption-key distribution, signing-key trust, rotation, recovery and revocation.
- Signed/encrypted acknowledgement and rejection package handling.
- Conflict-resolution behavior that actually applies the chosen resolution to the business row and sync revision state, then publishes the resolution event.
- Actor authorization and RBAC grant validation before incoming events are applied.
- Two-installation integration tests covering offline edits, duplicate/replay, package interruption, conflict recovery and rejoining after device revocation.
- A portable local runtime selection path that opens the same SQLite contract using the Node adapter. The browser file adapter is available; the local UI/runtime host still needs to select and validate the Node adapter.
- Browser persistence/performance tests with representative production-sized data, browser restart/permission-loss tests and Windows restart/recovery tests.

Until these are complete, the SQLite sync journal is a persistence foundation only. It does not yet provide an active end-to-end OneDrive/SharePoint synchronisation service. Do not use real corporate data or treat a package-file write as proof that a second device has received/applied the change.



### Device signing-key storage

The device signing private key is encrypted with a PBKDF2-derived AES-GCM wrapping key using a secret supplied separately by the installation administrator. Only ciphertext, salt, IV, KDF work factor and public key are stored in the local-only `projectflow_local_device_keys` SQLite table. This table is not included in sync snapshots, packages or backups intended for other devices. The wrapping secret is not persisted in SQLite or in the SharePoint/OneDrive hub. The same secret also derives the hub package-encryption key using a separate domain-separated salt.
