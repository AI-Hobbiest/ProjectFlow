# ProjectFlow Universal Installer and Incremental Updates

## Distribution contract

The first-install distribution is one ZIP named `ProjectFlow-Universal-Setup-v<version>.zip`. It contains:
- `Windows/ProjectFlow-Setup.exe` for Windows 10/11 x64.
- `macOS/ProjectFlow-Setup.pkg` for Apple Silicon (arm64) macOS.
- `Setup-ProjectFlow.cmd` and `Setup-ProjectFlow.command` launchers.
- A release manifest with version, platform, byte size and SHA-256 for each installer.

The ZIP may be divided into numbered parts below 10,000,000 bytes for transport. Reassembly must verify the full ZIP SHA-256 before extraction. The Windows and macOS installers remain separate native packages inside the one combined distribution.

## Installed layout

The app installation and user data are separate. The app updater may replace only files explicitly listed in a patch manifest. It must never replace, move, or delete:
- The active business SQLite database.
- The local credentials/security database.
- Owner private/public keys or signed Owner profile.
- Local sync configuration, device identity, or sync secrets.
- User-created backups or imported data.

Windows user data remains under `%LOCALAPPDATA%\ProjectFlow`. macOS user data belongs under `~/Library/Application Support/ProjectFlow`. Active SQLite files must not live in OneDrive or SharePoint.

## Incremental patch format

A patch is a ZIP containing:
- `patch-manifest.json`
- `payload/<relative application path>` for changed application files only.

Manifest schema:
```json
{
  "format": "projectflow-incremental-patch",
  "schemaVersion": 1,
  "patchId": "0.1.0-to-0.1.1",
  "fromVersion": "0.1.0",
  "toVersion": "0.1.1",
  "platform": "windows-x64",
  "files": [
    { "path": "App/dist/assets/example.js", "sha256": "64-character-hex-digest" }
  ]
}
```

Each patch is tied to an exact source version and one platform. No wildcard overwrite and no full app payload are allowed. The patch builder compares the previous approved release payload with the new payload and includes only files whose bytes changed. Bundled Node.js runtime changes are deliberately excluded from incremental patches and require a full installer, because the running updater cannot safely replace its own executable on every platform. Routine application/UI enhancements remain small file-level patches.

## Apply and rollback contract

1. Confirm the ProjectFlow runtime is stopped.
2. Validate manifest schema, platform and exact installed `fromVersion`.
3. Reject path traversal, duplicate paths, protected data paths and missing files.
4. Verify SHA-256 for every payload file before writing anything.
5. Back up every target file to a versioned rollback folder.
6. Apply changed files atomically.
7. Write installed version metadata last.
8. On any failure, restore all original files and keep user data untouched.
9. Run post-update health checks before declaring success.

The initial patch engine enforces file allowlisting, hashes, exact version/platform matching, protected data paths and rollback. One-click platform patch launchers are included. Release signing, pinned public-key verification, runtime-stop coordination and automated post-update health checks remain required before patches are approved for end-user distribution.

## Release policy

- Initial setup: one combined Windows + Apple Silicon ZIP.
- Routine enhancement: platform-specific small delta patches, not the universal ZIP.
- Database schema changes: explicit, versioned, transactional migrations with pre-migration backup and rollback/forward-recovery strategy.
- Full installer: only for first installation, major runtime replacement, or an explicitly documented recovery case.
- Release artifacts: retain per-platform full payloads privately as patch-generation baselines; users receive only the small patch unless a clean installation is requested.
- Never merge or publish a release until CI, regression tests, patch reassembly/checksum tests, and platform smoke tests pass.

## Current limitations

The Windows installer work is in draft PR #70. The macOS Apple Silicon package and GUI-first Owner setup are not yet complete. The patch engine is a foundation, not a claim that unattended end-user updates are already production-ready. macOS package signing/notarization and real-device installation tests are release gates.
