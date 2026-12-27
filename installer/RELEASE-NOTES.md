# ProjectFlow Windows installer

This installer package is built by the `Build Windows installer` GitHub Actions workflow.

## Distribution contract

- Windows 10/11 x64.
- Node.js 22 LTS is bundled as a private portable runtime; no machine-wide Node installation or npm access is required.
- The browser application, local API, SQL.js runtime and Owner utility are installed together.
- ProjectFlow business data, credentials and Owner identity remain under `%LOCALAPPDATA%\\ProjectFlow`, outside OneDrive/SharePoint.
- Uninstall deliberately retains user data and Owner keys.
- The release workflow emits the complete installer plus numbered binary parts, each below 10,000,000 bytes, with SHA-256 values in `parts-manifest.json`.

## First launch

The setup wizard installs the application and creates shortcuts. The first launch opens a local console to create the one-time Owner keypair and provision the Owner account. Password entry is hidden. This is a guided first-run console, not yet a native in-installer form page.

## Required release validation

Before calling a build production-ready, test on a clean Windows 10/11 x64 machine:

1. Install without Node.js installed and with network disconnected after download.
2. Complete first-run Owner provisioning; verify password input is not echoed.
3. Launch from Start Menu and desktop shortcuts; verify browser opens at the local service URL.
4. Open a second browser and verify it reaches the same local workspace.
5. Restart Windows and launch again; verify existing Owner identity and business data are preserved.
6. Upgrade over an existing installation; verify databases, Owner keys and configuration remain unchanged.
7. Uninstall; verify application binaries are removed while `%LOCALAPPDATA%\\ProjectFlow` remains intact.
8. Reassemble the split parts and verify the installer SHA-256 against the manifest.
9. Complete a two-PC OneDrive/SharePoint sync acceptance test separately; a successful local build is not proof of peer sync.

The first-run flow intentionally does not generate or export Owner private keys into OneDrive, SharePoint, GitHub, email or the package.
