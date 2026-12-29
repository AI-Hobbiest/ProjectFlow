PROJECTFLOW PORTABLE PACKAGE
============================

Platforms
- Windows 10/11 x64
- Apple Silicon Mac (arm64 / M-series)
- Intel Mac is not included.

Start
- Windows: double-click Start-ProjectFlow.cmd
- macOS: double-click Start-ProjectFlow.command (allow it to run if macOS asks)
- The first launch guides you through local Owner setup.
- Node.js 22 LTS and SQL.js are bundled. No separate Node.js, SQLite, npm, installer, administrator elevation, or internet access is required after download.

Portable folder
- App: application files and local API
- Runtime: bundled Node.js runtime
- Data: local Owner identity, credentials, business SQLite databases, logs and backups
Keep the complete ProjectFlow folder together on a local disk. Do not put the live SQLite database or Owner private key in OneDrive/SharePoint. Use ProjectFlow's encrypted delta-sync feature for cross-device data transfer.

Updates
- Routine application updates are delivered as platform-specific delta patches.
- Stop ProjectFlow before applying a patch.
- Extract the platform patch ZIP into a folder named Patch inside the ProjectFlow folder.
- Windows: double-click Apply-ProjectFlow-Patch.cmd. macOS: double-click Apply-ProjectFlow-Patch.command.
- Application patches change App only; Data and Runtime are not overwritten.
- A Node.js runtime upgrade requires a new full portable package.
- For a full-package upgrade: stop ProjectFlow, back up Data, then extract the new package over the existing ProjectFlow folder. Allow App and Runtime to be replaced, but do not delete, rename or replace your existing Data folder.
- Never extract a full package into a new folder and then discard the old Data folder.

macOS note
- If macOS blocks the downloaded .command launchers, use Finder's Open action if offered. If Gatekeeper quarantines the extracted folder, review the package source and then remove quarantine from the ProjectFlow folder with: xattr -dr com.apple.quarantine /path/to/ProjectFlow

Integrity
- The universal archive is split into parts below 10 MB.
- Reassembly helpers verify each part's size and SHA-256 and then verify the complete ZIP SHA-256 before extraction.
- SHA-256 detects corruption; it is not a publisher signature.
