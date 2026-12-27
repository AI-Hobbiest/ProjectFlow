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
- Node.js 22 LTS and SQL.js are bundled. No separate Node.js, SQLite, npm, or installer setup is required.

Portable folder
- App: application files
- Runtime: bundled Node.js runtime
- Data: local Owner identity, credentials, SQLite databases, logs and backups
Keep the complete ProjectFlow folder together on a local disk. Do not put the live SQLite database or Owner private key in OneDrive/SharePoint. Use ProjectFlow's encrypted delta-sync feature for cross-device data transfer.

Updates
- Routine application updates are delivered as platform-specific delta patches.
- Stop ProjectFlow before applying a patch.
- Updates must preserve Data and Runtime.
- Node.js runtime upgrades require a replacement portable package.
- Keep a backup of the Data folder before moving or replacing the package.

No installer, administrator elevation, code-signing certificate, or notarisation is required.
