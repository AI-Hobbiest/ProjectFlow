$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$app = Join-Path $root 'App'
$node = Join-Path $root 'Runtime/node.exe'
$data = Join-Path $root 'Data'
$owner = Join-Path $data 'Owner'
$businessData = Join-Path $data 'data'
$businessDb = Join-Path $businessData 'projectflow.sqlite'
$credentials = Join-Path $businessData 'security.sqlite'
if ((Test-Path $businessDb) -or (Test-Path $credentials)) {
  throw 'This installation already contains ProjectFlow data. Owner setup is a one-time operation and will not overwrite it.'
}
New-Item -ItemType Directory -Force -Path $owner, $businessData | Out-Null
if (-not (Test-Path (Join-Path $owner 'owner-private.pem'))) {
  & $node (Join-Path $app 'scripts/projectflow-owner.mjs') keygen --key-dir $owner
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the Owner identity keypair.' }
}
& powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File (Join-Path $root 'ProjectFlow-Setup-Owner.ps1') -NodePath $node -OwnerScript (Join-Path $app 'scripts/projectflow-owner.mjs') -KeyDir $owner -DataDir $businessData
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'Start-ProjectFlow.ps1')
