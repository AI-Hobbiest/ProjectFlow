# GitHub-backed ProjectFlow demo synchronisation

## Purpose

The public GitHub Pages deployment is a demonstration environment. Each browser retains its own SQLite database in origin-private storage. The `projectflow-demo-data` branch is used only as an encrypted package-exchange hub; it is not the live SQLite database and is not a production persistence service.

## Topology

- Application source and GitHub Pages deployment remain on `main`.
- Demo sync files are committed to the separate `projectflow-demo-data` branch. Writes to that branch do not trigger the Pages workflow.
- Each browser uses the existing SQLite outbox, package codec, signatures, device trust and incoming-event authorization.
- GitHub stores immutable encrypted `.pfpkg` event packages and signed `.ack` acknowledgements below `projectflow-demo-sync/<hub-id>/`.
- Package contents are encrypted before upload using the existing AES-GCM package protocol and authenticated with the existing ECDSA device signatures.
- The routine package size is capped below 700 KiB to remain within the GitHub Contents API's reliable content-response range.

## Setup

An administrator creates a fine-grained GitHub personal access token restricted to `AI-Hobbiest/ProjectFlow`, with repository Contents read/write permission. The token is entered into Administration → Data & Sync → GitHub demo and is held in page memory only. It is not stored in SQLite, local storage, browser cookies or sync packages. It must be re-entered after a page reload.

Every participating browser must use:
- the same hub ID;
- the same shared sync secret (at least 24 characters);
- its own local device-key unlock secret;
- its own GitHub token with access to the demo repository.

The first device connects and exports its public device invitation. Other devices connect with the same hub ID and secrets, then exchange public invitations. The Owner explicitly trusts each device invitation before package exchange. Private signing keys are not exported.

## Security and limitations

This mode is **demo-only**. The repository is public, so branch names, filenames, commit history, timestamps and package sizes are visible. Package payloads are encrypted, but metadata is not. Do not place real project, corporate, customer, personal, regulated or confidential data in this demo.

A fine-grained token with Contents write permission is powerful enough to modify repository content within its configured scope. ProjectFlow does not proxy GitHub API calls: the token is used directly by the browser and is therefore exposed to that browser's runtime and extensions while the page is open. Use a dedicated, narrowly scoped, short-lived token and revoke it after the demonstration. Never share one token with untrusted users.

GitHub is a file transport, not a transactional multi-user database. Concurrent devices publish immutable uniquely named packages; the existing sync engine handles duplicate delivery, signatures, receipts, authorization and record conflicts. GitHub API rate limits, network latency and repository write contention can delay synchronisation. Offline changes remain queued in local SQLite and retry later.

This mode must not be represented as production-grade central SQLite persistence, immediate revocation, or a secure substitute for an approved backend. Production data requires an authenticated server-side service or an approved enterprise storage platform.
