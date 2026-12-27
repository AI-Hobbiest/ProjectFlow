$ErrorActionPreference = 'Stop'
$homePath = Join-Path $env:LOCALAPPDATA 'ProjectFlow'
$pidFile = Join-Path $homePath 'runtime.pid'
if (-not (Test-Path $pidFile)) { exit 0 }
$pidValue = 0
if (-not [int]::TryParse((Get-Content $pidFile -Raw).Trim(), [ref]$pidValue)) {
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  exit 0
}
try {
  $details = Get-CimInstance Win32_Process -Filter "ProcessId = $pidValue" -ErrorAction Stop
  if ($details -and $details.CommandLine -like '*dist-local*localServer.js*') {
    Stop-Process -Id $pidValue -Force -ErrorAction Stop
  }
} catch {
  if ($_.Exception.Message -notmatch 'Cannot find a process') { throw }
}
Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 20; $i++) {
  try {
    Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:4173/' -TimeoutSec 1 | Out-Null
    Start-Sleep -Milliseconds 500
  } catch { exit 0 }
}
throw 'ProjectFlow is still responding on its local port. The update or stop was not completed.'
