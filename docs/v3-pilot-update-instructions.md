# ProjectFlow V3 Pilot — Update Instructions

**Package type:** Incremental update only  
**Target:** Existing ProjectFlow local runtime pilot  
**Data policy:** Preserve the current local database and all user data  
**Release status:** Pilot only; not approved for production multi-user work

## Before applying the V3 package

1. Close ProjectFlow in the browser.
2. Stop the local ProjectFlow runtime using its normal stop/close method.
3. Confirm the runtime process has exited.
4. Make a backup of the complete existing ProjectFlow data directory using the currently approved backup method. Do not put the only backup inside the OneDrive-synchronised shared workspace.
5. Record the current application version and the data directory location.
6. Do not delete, rename or move the existing data directory.

## Apply the incremental package

1. Extract the V3 update package to a temporary local folder outside OneDrive.
2. Read the included release manifest and confirm that the package's required base version matches the installed version.
3. Replace only the application files explicitly listed in the package manifest. Do not replace the data directory, database, attachments, backups, logs or user configuration.
4. If the package includes a schema migration, run it only through the supplied migration runner and only after backup validation. Never open or edit the SQLite database manually.
5. Start ProjectFlow and verify the installed version in the application.
6. Confirm existing projects, tasks, resources, memberships and audit history remain visible.
7. Run the release smoke-test checklist.
8. Keep the backup until the new version has been used and verified.

## Enable the Shared File Store pilot

Do not point the shared store at a folder containing existing unrelated documents. Create a dedicated SharePoint document library folder and ensure all pilot users have the required read/write permissions.

The V3 pilot should initially use a disposable test workspace and synthetic records. Do not migrate confidential or business-critical project records until the multi-user acceptance tests have passed and corporate information-security approval is obtained.

Each user must have the same SharePoint library synchronised locally through OneDrive. Select the local synchronised folder path in ProjectFlow. Do not use a browser URL, SharePoint web URL, OneDrive cloud placeholder path that is not locally available, or a mapped network drive unless separately validated.

Run the permission probe and verify that ProjectFlow can create, read, rename and delete a temporary test file. Then perform the two-user tests in the V3 acceptance checklist. A local file write does not mean OneDrive has completed upload or that another user has received it.

## Rollback

1. Stop ProjectFlow completely.
2. Preserve the failed application folder and diagnostic logs for investigation.
3. Restore only the previous application files from the pre-update backup/package.
4. Restore the database only if a migration changed it and the migration report confirms the prior database is the matching rollback point.
5. Never overwrite a newer database with an older backup without first preserving the newer copy for recovery.
6. Restart and verify the previous version and data.

If the package's base version does not match, the manifest/checksum fails, the backup cannot be validated, or the migration report is incomplete, stop and do not continue.

## Known limitations

- This is not a one-click update. V4 is planned to introduce the Update Wizard.
- SharePoint/OneDrive synchronisation is asynchronous and may be delayed.
- The pilot does not provide transactional guarantees across multiple records.
- Folder write permissions are not equivalent to application-level server-enforced RBAC.
- Do not treat local file presence as proof of remote synchronisation.
- Do not use this pilot as the sole store for business-critical records.
