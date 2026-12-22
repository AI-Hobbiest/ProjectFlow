# ProjectFlow V3 — SharePoint-Synced File Store Pilot

**Status:** Design and implementation gate for V3 pilot. Not production-approved.
**Target:** Local ProjectFlow clients on Windows first, with a platform-neutral storage contract for macOS.
**Constraints:** No hosted application, no database provisioning, no Graph API write permission. Users can read/write files in a SharePoint document library synchronised through OneDrive.

## 1. Architecture decision

V3 retains the existing local persistence path and introduces a separately selectable shared-file pilot. The shared folder is accessed only through the operating system's synchronised filesystem path. It does not call Microsoft Graph and does not automate Office/SharePoint web interfaces.

The SharePoint-synchronised folder is a replicated file store, not a transactional database. OneDrive synchronisation is asynchronous. A successful local write means only that the local filesystem accepted the write; it does not prove that another user's device has received it.

The V3 feature must therefore be labelled **Pilot / eventual consistency** and must not be marketed as a production database replacement.

## 2. Data model: immutable change envelopes

Do not let clients edit a shared project/task JSON file in place. Each committed change is an immutable envelope with a globally unique event ID and a deterministic filename:

`events/<workspace-id>/<yyyy>/<mm>/<event-id>.json`

Envelope fields:
- `schemaVersion`
- `eventId` (UUID)
- `workspaceId`
- `entityType` and `entityId`
- `operation` (create/update/archive/delete-request)
- `baseVersion` (the entity version observed by the editor)
- `resultVersion`
- `actorId` (local configured identity; not cryptographic proof)
- `createdAtUtc`
- `payload` (validated domain patch or snapshot)
- `payloadHash` (SHA-256 of canonical payload)

Event files are write-once. If the target filename already exists, generate a new event ID; never overwrite an existing event. Use a temporary file in the same directory followed by rename for local write completion, but do not assume this rename is atomic across devices or across the OneDrive service.

## 3. Local cache and projection

Each client maintains its own local SQLite cache/projection. The cache is disposable and rebuildable from the shared event set plus the versioned seed/manifest. It is not copied to SharePoint and is never opened by another user's client.

The projection engine:
1. Enumerates event files and ignores temporary/incomplete files.
2. Validates envelope schema, event ID, path, payload hash and supported schema version.
3. De-duplicates by event ID.
4. Orders events deterministically by `createdAtUtc`, actor ID, then event ID for repeatable replay. This ordering is not treated as a global causal order.
5. Applies only events whose `baseVersion` matches the current entity version.
6. Records non-matching events as conflicts; it never silently applies last-writer-wins.
7. Rebuilds entity views and sync status from the validated event set.

Clock timestamps are informational only. Conflict decisions must use entity versions and causal/base-version checks, not timestamps alone.

## 4. Concurrent edits and conflicts

If two clients edit the same entity from the same base version, both immutable events may arrive. The first event selected by deterministic replay advances the entity version; the other event is retained and marked as a conflict. The UI must show both proposed changes and require an explicit resolution that creates a new resolution event referencing the conflicting event IDs.

There is no safe general-purpose distributed lock based solely on OneDrive-synchronised lock files. Lock files may be delayed, duplicated or observed out of order. V3 must not claim that a lock file guarantees mutual exclusion.

Different entities can be edited independently. Operations spanning multiple entities are not atomic. The domain layer must avoid pretending that a multi-entity operation is one database transaction. Where consistency requires multiple records, use a staged workflow with an explicit commit/complete event and recovery state.

## 5. Folder layout

```text
<ProjectFlow Shared Workspace>/
  workspace.json
  manifest/
    format-version.json
  events/
    <workspace-id>/<yyyy>/<mm>/<event-id>.json
  attachments/
    <entity-id>/<attachment-id>.<ext>
  snapshots/
    <snapshot-id>.json
  client-diagnostics/
    <client-id>/<date>.json
```

Do not store credentials, passwords, access tokens, personal local SQLite databases or machine-specific paths in the shared folder. Audit events must not contain secrets.

Snapshots are optional accelerators only. They must include the event-set watermark and hash; a client must be able to validate them and replay later events. A snapshot never replaces the underlying immutable event history.

## 6. Synchronisation states

- **Local only:** change exists in local outbox and has not been written to the shared folder.
- **Written locally:** file write completed; OneDrive upload is not confirmed.
- **Awaiting remote:** local OneDrive client has not reported completion or remote presence cannot be verified.
- **Available locally:** event is present in this client's synchronised folder and has passed validation.
- **Conflict:** event base version does not match the current entity version.
- **Error:** invalid schema/hash, access denied, path unavailable, disk full or unsupported format.

Do not show a green "Synced" indicator merely because a file exists locally. Without a reliable OneDrive sync-status API, the product should use the honest label **Saved to shared folder (sync may be pending)**. A later client that observes the event can report it as received.

## 7. Safety, permissions and retention

- SharePoint document-library permissions remain the access boundary.
- Application role selection is not a security boundary against a user who can edit the files directly.
- V3 cannot claim server-enforced RBAC. Users with folder write access can technically alter or delete files outside ProjectFlow.
- Use immutable event IDs and payload hashes to detect accidental modification, not to claim tamper-proof audit.
- A hash chain alone is not sufficient to prevent malicious rewriting when a user can rewrite the whole folder.
- Retention, version history, recycle bin and backup policies must be confirmed with the SharePoint owner.
- Never automatically purge events or conflict files.

## 8. Migration and mode switching

Personal Offline Mode remains the default. Enabling Shared File Store requires an explicit workspace setup flow:
1. Choose an existing synchronised folder.
2. Verify read/write/create/rename/delete test permissions using a temporary probe folder and clean it up.
3. Create or validate workspace metadata.
4. Export local records to a migration package.
5. Validate IDs, relationships and counts.
6. Preview the import and duplicate/conflict report.
7. Write initial immutable seed events.
8. Rebuild a fresh local projection from the shared event set.
9. Compare counts and domain invariants before enabling shared mode.

Do not merge local and shared workspaces automatically. Mode switching is a controlled migration with backup and a clear source-of-truth decision.

## 9. Required V3 acceptance tests

V3 is not ready for a user package until all applicable tests pass on real OneDrive-synchronised folders and at least two separate user profiles/devices:

- First workspace creation and permission probe.
- Two clients create different entities; both eventually observe both entities.
- Two clients edit the same entity from the same base version; one conflict is retained and surfaced.
- Conflict resolution creates a new immutable event; no event is overwritten.
- Offline edit, reconnect and eventual event discovery.
- Duplicate event discovery and repeated replay are idempotent.
- Partial/temp file ignored; malformed JSON and bad hash quarantined with diagnostics.
- Folder temporarily unavailable, read-only, disk full and access denied.
- OneDrive conflict-copy/duplicate-file scenarios.
- Clock skew; event ordering does not silently resolve conflicts.
- Local cache deletion and full projection rebuild.
- App restart and machine restart.
- Windows path with spaces and non-ASCII characters.
- Windows-to-macOS file-format interoperability before Mac shared-mode support is declared.
- Existing Personal Offline Mode regression and no loss of local SQLite data.

A simulator/unit test is not a substitute for the two-device OneDrive acceptance test.

## 10. V3 scope boundary

V3 is a controlled technical pilot. It must not be described as enterprise-grade multi-user collaboration. If corporate usage requires strict transactions, guaranteed immediate consistency, server-enforced RBAC or tamper-resistant audit, this file-store architecture is insufficient and requires an approved central service/database.

## 11. V4 direction

V4 and later updates must use an in-application Update Wizard. The wizard must validate package signature/checksums and compatibility, inspect current version and schema, check free space and application state, create and verify backups, stage files, run migrations against a copy, execute health checks, activate only on success, preserve rollback points, and produce an audit report. No manual file-copy update procedure should be the normal V4 workflow.
