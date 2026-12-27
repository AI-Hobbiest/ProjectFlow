PROJECTFLOW UNIVERSAL SETUP

This is the first-install package for:
- Windows 10/11 x64
- Apple Silicon Macs (M-series)

Download every ProjectFlow-Universal-Setup part and parts-manifest.json into one folder.
On Windows, run Reassemble-Universal-ProjectFlow.ps1.
On macOS, run Reassemble-Universal-ProjectFlow.command.
The reassembly helper checks every part and the complete archive SHA-256 before creating the ZIP.
Then extract the ZIP and run Setup-ProjectFlow.cmd (Windows) or Setup-ProjectFlow.command (macOS).

FUTURE UPDATES
Routine enhancements will be delivered as small platform-specific delta patches, not this full universal installer.
A patch is tied to an exact installed version, verifies file hashes, backs up changed files and rolls back on failure.
The business database, local credentials, Owner identity, sync configuration and secrets are outside the patchable application area.

Do not apply a patch while ProjectFlow is running. Do not place the active database or Owner private key in OneDrive or SharePoint.
The universal setup and patch pipeline remain under validation until clean Windows and Apple Silicon Mac installation/update tests pass.
