$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$app = Join-Path $root 'App'
$runtime = Join-Path $root 'Runtime/node.exe'
$data = Join-Path $root 'Data'
$businessData = Join-Path $data 'data'
$businessDb = Join-Path $businessData 'projectflow.sqlite'
$credentials = Join-Path $businessData 'security.sqlite'
$server = Join-Path $app 'dist-local/localServer.js'
$pidFile = Join-Path $data 'runtime.pid'
New-Item -ItemType Directory -Force -Path $data, $businessData | Out-Null
if (-not (Test-Path $runtime) -or -not (Test-Path $server)) { throw 'ProjectFlow portable files are incomplete. Re-extract the package.' }

# A fresh portable installation joins an existing workspace by default.
# Owner creation is a separate, explicit one-time operation.
if (-not (Test-Path $businessDb) -or -not (Test-Path $credentials)) {
  if ((Test-Path $credentials) -and -not (Test-Path $businessDb)) {
    throw 'ProjectFlow credential data exists without its workspace database. Existing data has been preserved. Use the recovery workflow; do not delete the Data folder.'
  }
  & powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File (Join-Path $root 'ProjectFlow-Join-Workspace.ps1') -NodePath $runtime -AppDirectory $app -DataDirectory $data
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  if (-not (Test-Path $businessDb) -or -not (Test-Path $credentials)) {
    throw 'Workspace enrolment did not complete. No existing ProjectFlow data was changed.'
  }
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
  $p = Start-Process -FilePath $runtime -ArgumentList ('"' + $server + '"') -WorkingDirectory $app -NoNewWindow -PassThru
} finally { $env:PROJECTFLOW_HOME = $previousHome }
Set-Content -Path $pidFile -Value $p.Id
for ($i=0; $i -lt 60; $i++) {
  if ($p.HasExited) { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue; throw 'ProjectFlow stopped during startup. Review Data/runtime-error.log.' }
  try { Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:4173/' -TimeoutSec 2 | Out-Null; Start-Process 'http://127.0.0.1:4173/'; Wait-Process -Id $p.Id; Remove-Item $pidFile -Force -ErrorAction SilentlyContinue; exit 0 } catch { Start-Sleep -Seconds 1 }
}
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
throw 'ProjectFlow did not become ready. Check Data/runtime-error.log.'
