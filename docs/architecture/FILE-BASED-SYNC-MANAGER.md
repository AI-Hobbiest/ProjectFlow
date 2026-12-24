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

## 10. Current implementation status in the integration branch

The following low-level foundations are present in the integration branch:
- The versioned package codec and user-level scheduler are implemented with unit tests.
- SQLite schema version 2 adds the durable outbox, receipt/replay registry, record revision/tombstone state, conflict snapshots, trusted-device records and sync metadata.
- When a local SQLite store has an explicitly configured hub/device/actor identity, business writes are captured as outbox events in the same SQLite transaction. Existing rows are snapshotted when that identity is first configured.
- A low-level incoming-event application method performs payload/revision checks, records receipts and preserves conflicts instead of blindly overwriting a mismatched local record.
- Version 1 SQLite business databases are migrated additively; existing business rows are preserved.

These foundations are **not yet an active end-to-end sync feature**:
- The hosted React application continues to use the existing Dexie v5 store and browser authentication path. The SQLite store and sync journal are not selected by the hosted UI.
- The local runtime does not yet wire sync identity into authenticated Owner/device setup, and the running UI does not yet use the SQLite store for its business writes.
- No package runner currently connects the outbox to the codec, writes immutable packages, scans/imports packages, or publishes acknowledgements.
- The incoming-event method is a low-level storage operation. It must only be called after package signature verification, trusted-device and hub checks, actor grant/scope validation, sequence checks and other policy gates. Multi-event package atomicity is still required.
- Device enrollment/approval, secure private-key storage, key rotation/recovery/revocation, manual package UI, automatic folder adapter, Owner/user sync status and functional conflict resolution remain outstanding.
- The current conflict resolver records a resolution decision but does not yet apply a selected resolution to the business row and revision state.

Do not treat the merge of this foundation as Milestone 1 completion, operational multi-device synchronisation, or approval to use real corporate data. Milestone 1 begins only after the hosted regression sanity pass and the local runtime/store boundary is implemented and validated.
