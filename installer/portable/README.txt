PROJECTFLOW PORTABLE PACKAGE
============================

Platforms
- Windows 10/11 x64
- Apple Silicon Mac (arm64 / M-series)
- Intel Mac is not included.

Normal user setup (non-Owner)
- Windows: double-click Start-ProjectFlow.cmd.
- macOS: double-click Start-ProjectFlow.command.
- On first launch, select the synchronised ProjectFlow Bootstrap folder in SharePoint/OneDrive, select the Owner-issued enrolment invitation, and create a local password.
- This joins an existing workspace. It does not create an Owner or grant Administrator rights.
- Subsequent launches open ProjectFlow directly. No setup prompts are repeated.

The one-time Owner setup
- Run Setup-ProjectFlow-Owner.cmd (Windows) or Setup-ProjectFlow-Owner.command (macOS) on the single Owner workstation only.
- Complete the Owner setup once. Keep Data/Owner/owner-private.pem protected on that workstation; never copy it to SharePoint or another installation.
- Publish a bootstrap snapshot from the Owner workstation with the bundled Node runtime:
  Runtime/node.exe App/scripts/create-projectflow-bootstrap.mjs --database Data/data/projectflow.sqlite --owner-profile Data/Owner/owner-profile.json --owner-public-key Data/Owner/owner-public.pem --owner-private-key Data/Owner/owner-private.pem --workspace-id YOUR-WORKSPACE-ID --output PATH-TO-SHAREPOINT-BOOTSTRAP
  On macOS, use Runtime/bin/node instead of Runtime/node.exe.
- The bootstrap folder contains the business database snapshot and public Owner identity only. It never contains security.sqlite or the Owner private key.
- Create an invitation for an existing active workspace user:
  Runtime/node.exe App/scripts/projectflow-enrolment.mjs invite --key-dir Data/Owner --database Data/data/projectflow.sqlite --workspace-id YOUR-WORKSPACE-ID --user-id EXISTING-USER-ID --output user-invitation.json
- Share the invitation securely with that user. Invitations expire after seven days by default. A new invitation is required after the user's role changes.
- Only the Owner can create invitations. A non-Owner cannot enrol with the reserved Administrator role.

Storage and synchronisation
- SharePoint/OneDrive is a bootstrap and encrypted file-transfer location, not a live SQLite database server.
- Each installation receives its own local SQLite copy. Never open the SharePoint bootstrap database directly.
- Do not copy security.sqlite, device private keys, sync secrets, or owner-private.pem into SharePoint.
- After bootstrap, ProjectFlow's encrypted delta-sync protocol transfers subsequent changes. Local work remains available when SharePoint is offline and synchronises when connectivity returns.
- Keep the complete ProjectFlow folder together on a local disk.

Bundled runtime
- Node.js 22 LTS and SQL.js are bundled. No separate Node.js, SQLite, npm, installer, administrator elevation, or internet access is required after download.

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
- If macOS blocks downloaded .command launchers, use Finder's Open action if offered. If Gatekeeper quarantines the extracted folder, review the package source and then remove quarantine from the ProjectFlow folder with: xattr -dr com.apple.quarantine /path/to/ProjectFlow

Integrity
- The universal archive is split into parts below 10 MB.
- Reassembly helpers verify each part's size and SHA-256 and then verify the complete ZIP SHA-256 before extraction.
- SHA-256 detects corruption; it is not a publisher signature.
