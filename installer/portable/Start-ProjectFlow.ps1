$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$app = Join-Path $root 'App'
$runtime = Join-Path $root 'Runtime/node.exe'
$data = Join-Path $root 'Data'
$owner = Join-Path $data 'Owner'
$businessData = Join-Path $data 'data'
$server = Join-Path $app 'dist-local/localServer.js'
$pidFile = Join-Path $data 'runtime.pid'
New-Item -ItemType Directory -Force -Path $data, $owner, $businessData | Out-Null
if (-not (Test-Path $runtime) -or -not (Test-Path $server)) { throw 'ProjectFlow portable files are incomplete. Re-extract the package.' }
if (-not (Test-Path (Join-Path $owner 'owner-private.pem'))) {
  & $runtime (Join-Path $app 'scripts/projectflow-owner.mjs') keygen --key-dir $owner
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the local Owner identity.' }
}
if (-not (Test-Path (Join-Path $businessData 'security.sqlite')) -or -not (Test-Path (Join-Path $owner 'owner-profile.json'))) {
  & powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File (Join-Path $root 'ProjectFlow-Setup-Owner.ps1') -NodePath $runtime -OwnerScript (Join-Path $app 'scripts/projectflow-owner.mjs') -KeyDir $owner -DataDir $businessData
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
if (Test-Path $pidFile) {
  $oldPid = 0
  if ([int]::TryParse((Get-Content $pidFile -Raw).Trim(), [ref]$oldPid)) {
    $p = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
    if ($p) {
      try {
        $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId = $oldPid").CommandLine
        if ($cmd -like "*$server*") { Start-Process 'http://127.0.0.1:4173/'; exit 0 }
      } catch {}
    }
  }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}
$previousHome = $env:PROJECTFLOW_HOME
$env:PROJECTFLOW_HOME = $data
try {
  $p = Start-Process -FilePath $runtime -ArgumentList ('"' + $server + '"') -WorkingDirectory $app -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $data 'runtime.log') -RedirectStandardError (Join-Path $data 'runtime-error.log')
} finally { $env:PROJECTFLOW_HOME = $previousHome }
Set-Content -Path $pidFile -Value $p.Id
for ($i=0; $i -lt 60; $i++) {
  if ($p.HasExited) { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue; throw 'ProjectFlow stopped during startup. Check Data/runtime-error.log.' }
  try { Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:4173/' -TimeoutSec 2 | Out-Null; Start-Process 'http://127.0.0.1:4173/'; exit 0 } catch { Start-Sleep -Seconds 1 }
}
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
throw 'ProjectFlow did not become ready. Check Data/runtime-error.log.'
