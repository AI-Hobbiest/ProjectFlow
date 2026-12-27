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

The patch engine enforces file allowlisting, hashes, exact version/platform matching, protected data paths, destination-path preflight checks and rollback. One-click Windows and macOS patch launchers stop the local runtime, apply the patch, and restart ProjectFlow. The Windows runtime is launched hidden in the background with PID/log tracking and a health check; the macOS app uses a background process with PID tracking and a health check. Windows first-run Owner provisioning uses a native dialog with masked password fields; macOS uses native dialogs with masked password fields. Credentials are passed to the provisioning process over standard input, not command-line arguments. Automated post-update health checks are part of the platform launchers. Cryptographic patch authenticity verification is still a release blocker: the updater must verify a signed patch manifest against a pinned public key before applying any patch.

## Release policy

- Initial setup: one combined Windows + Apple Silicon ZIP.
- Routine enhancement: platform-specific small delta patches, not the universal ZIP.
- Database schema changes: explicit, versioned, transactional migrations with pre-migration backup and rollback/forward-recovery strategy.
- Full installer: only for first installation, major runtime replacement, or an explicitly documented recovery case.
- Release artifacts: retain per-platform full payloads privately as patch-generation baselines; users receive only the small patch unless a clean installation is requested.
- Never merge or publish a release until CI, regression tests, patch reassembly/checksum tests, and platform smoke tests pass.

## Current limitations

The Windows installer and universal installer/patch work are tracked in draft PRs #70 and #71. Latest CI run #99 passed the Windows, Apple Silicon macOS and universal packaging jobs. The universal ZIP is 95,919,940 bytes, split into 11 parts (each below 10,000,000 bytes); CI reassembled the parts and verified archive SHA-256 `aa5e1568c21904992cc487cbaeaeed0eb202b5252af94c513266b96fc9d69871`. These are engineering artifacts only, not approved user installers.

**Signing remains a hard release gate.** Windows requires a trusted Authenticode code-signing certificate. macOS requires Apple Developer Program membership, Developer ID Application and Developer ID Installer certificates, and notarization. Credentials must be stored as protected GitHub Actions secrets; they must never be committed to the repository or pasted into chat. The Windows EXE and macOS app/package must be signed and verified, and the package notarized/stapled, before the universal archive is assembled for user distribution. Incremental patch manifests also require a protected signing key and pinned public-key verification; SHA-256 alone detects corruption but does not authenticate the publisher.

Clean Windows 10/11 and Apple Silicon hardware install/upgrade acceptance, plus two-device OneDrive/SharePoint sync acceptance, remain final validation gates after signed artifacts are available. The user has requested no interim or unsigned installer handover. Bundled Node.js runtime changes require a full installer; routine app/UI changes use small platform-specific delta patches.
