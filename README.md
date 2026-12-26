# ProjectFlow

**ProjectFlow** is a local-first Delivery Management System for Waterfall, Agile and Hybrid delivery. It brings project lifecycle, work planning, risks, governance, resources, delivery intelligence and reporting into one role-aware workspace.

## Deployment modes

### Hosted development workspace

The GitHub Pages build is available at:

https://ai-hobbiest.github.io/ProjectFlow/

It creates a private SQLite database in that browser profile's origin-private storage (OPFS). That data is **not shared** between browsers or devices. This hosted build is intended for development and acceptance testing, not as a central multi-user database.

### Shared local workspace (Windows work laptop)

The local runtime starts one Node-owned SQLite database on the PC. All browsers opened on that PC connect to the same local API and therefore see the same workspace. The active database is stored outside OneDrive/SharePoint.

Requirements:
- Node.js 22 LTS (64-bit) and npm.
- A Windows user account with permission to write under %LOCALAPPDATA%.
- For multi-device exchange, a OneDrive/SharePoint shared folder that is synchronised locally on each participating PC.

Download the ZIP named ProjectFlow-Local-<commit SHA> from the latest successful Build and deploy ProjectFlow workflow run on main (Actions → latest successful main run → Artifacts). Extract it to a local folder outside OneDrive/SharePoint. The ZIP already contains the browser build, local Node server and SQL.js runtime. No npm install or package-registry connection is needed after extraction. Node.js 22 LTS must still be installed once.

From the extracted ZIP, open PowerShell in that folder:

    node scripts/projectflow-owner.mjs keygen
    node scripts/projectflow-owner.mjs provision --data-dir "$env:LOCALAPPDATA\ProjectFlow\data"
    .\Start-ProjectFlow.bat

The Owner keypair is created under %LOCALAPPDATA%\ProjectFlow\Owner. The provisioning command asks for the Owner username, name, email and a password through the terminal (the password is hidden). The Owner is the one and only Administrator. Browser-based Administrator creation is disabled.

Open the address printed by the local runtime (default http://127.0.0.1:4173) in any browser on that PC. Keep the terminal window running while ProjectFlow is in use; the Node service owns the two-minute synchronisation schedule.

### Adding another PC to the same workspace

The workspace Owner profile must be the same on every installation. On the first PC, securely copy these three files from %LOCALAPPDATA%\ProjectFlow\Owner to the same local Owner folder on the second PC:

- owner-private.pem
- owner-public.pem
- owner-profile.json

Use an encrypted removable drive or another separately secured offline transfer. **Never put the Owner private key in GitHub, OneDrive, SharePoint, email or the ProjectFlow sync folder.** These files establish the same Owner identity; they do not contain a login password.

On the second PC:

    node scripts/projectflow-owner.mjs provision --data-dir "$env:LOCALAPPDATA\ProjectFlow\data"
    .\Start-ProjectFlow.bat

Provision a separate local password for that installation. Both PCs will now use the same immutable Owner user ID and Administrator profile, while each keeps its own password hash and SQLite file locally.

### Configure encrypted multi-device sync

On each PC, sign in as the Owner, then open **Administration → Data & Sync**.

Enter the same hub ID, the local path of the same shared OneDrive/SharePoint folder, the same shared sync secret (at least 24 characters), and a device-key unlock secret unique to that PC (at least 24 characters). Copy the folder path from File Explorer after OneDrive/SharePoint has synchronised the folder.

Then export the device invitation from each PC and import it on the other PC. The Owner explicitly trusts each signing key. Current revocation is local to the installation where it is performed; to fully stop a device, revoke it on every remaining trusted PC. Hub-wide signed revocation broadcast is a future protocol enhancement.

The two-minute service exchanges encrypted change-event packages, tombstones and acknowledgements. It does **not** copy the active SQLite database into OneDrive/SharePoint. A successful local sync cycle does not prove that OneDrive has uploaded the package or that another PC has applied it; use the sync status and peer acknowledgement results to verify exchange.

**Never select the active ProjectFlow data directory as the sync folder.** The shared folder is only an immutable package-exchange hub.

## Data and recovery safeguards

- Existing Dexie data is retained as a rollback source during browser migration.
- The SQLite migration engine validates the application ID, schema and integrity before activating a database.
- Local credentials and device private keys are not included in business-data sync packages.
- Passwords must be enrolled locally on each installation; they are never synchronised.
- Server-side authorization validates each local transaction against the signed-in user’s selected workspace/project role and project assignments.
- Conflicting remote updates are recorded as conflicts rather than silently overwriting local work.
- Keep separate, current backups of each local SQLite installation. Do not use a live SQLite file in a synced OneDrive folder.

## Build and test

    npm install
    npm test
    npm run build
    npm run build:local

The GitHub Actions workflow runs unit tests, the browser production build, the local Node runtime bundle and the Owner utility syntax check for pull requests.

## Repository workflow

- main is the deployed baseline.
- Feature work is developed on short-lived pull-request branches.
- Production deploys from main after CI passes.
- Do not commit SQLite files, backups, sync packages, passwords, Owner keys or other private user data.

See docs/architecture/LOCAL-FIRST-PERSISTENCE-MIGRATION.md for the storage and sync architecture, including current limitations and release gates.

## GitHub demo synchronisation

The GitHub Pages demonstration can exchange encrypted, signed SQLite change packages through the dedicated `projectflow-demo-data` branch. Configure it under Administration → Data & Sync → GitHub demo. This is a package-exchange demonstration, not a central SQLite database. It requires a narrowly scoped fine-grained GitHub token with Contents read/write access; the token is held in page memory only. Because the repository is public, use sample data only. See [GitHub demo sync architecture](docs/architecture/GITHUB-DEMO-SYNC.md) for setup, security boundaries and limitations.
