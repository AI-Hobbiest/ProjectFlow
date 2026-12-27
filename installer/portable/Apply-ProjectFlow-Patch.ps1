param([Parameter(Mandatory=$false)][string]$PatchFolder = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$app = Join-Path $root 'App'
$data = Join-Path $root 'Data'
$node = Join-Path $root 'Runtime/node.exe'
if (-not $PatchFolder) { $PatchFolder = Join-Path $root 'Patch' }
if (-not (Test-Path (Join-Path $PatchFolder 'patch-manifest.json'))) { throw 'Copy and extract the platform patch into the Patch folder, then retry.' }
& (Join-Path $root 'Stop-ProjectFlow.ps1')
if ($LASTEXITCODE -ne 0) { throw 'ProjectFlow could not be stopped safely. Patch cancelled.' }
$env:PROJECTFLOW_HOME = $data
& $node (Join-Path $app 'scripts/apply-projectflow-patch.mjs') $PatchFolder $app
if ($LASTEXITCODE -ne 0) { throw 'Patch failed. The patch engine will attempt rollback; inspect the message above.' }
Write-Host 'ProjectFlow application files updated. Your Data folder and bundled Runtime were not modified.'
$answer = Read-Host 'Start ProjectFlow now? (Y/N)'
if ($answer -match '^(Y|YES)$') { & (Join-Path $root 'Start-ProjectFlow.ps1') }
