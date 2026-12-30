$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$data = Join-Path $root 'Data'
$pidFile = Join-Path $data 'runtime.pid'
if (-not (Test-Path $pidFile)) { exit 0 }
$pidValue = 0
if ([int]::TryParse((Get-Content $pidFile -Raw).Trim(), [ref]$pidValue)) {
  $details = Get-CimInstance Win32_Process -Filter "ProcessId = $pidValue" -ErrorAction SilentlyContinue
  $server = Join-Path $root 'App/dist-local/localServer.js'
  if ($details -and $details.CommandLine -like "*$server*") { Stop-Process -Id $pidValue -Force }
}
Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
for ($i=0; $i -lt 20; $i++) {
  try { Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:4173/' -TimeoutSec 1 | Out-Null; Start-Sleep -Milliseconds 500 }
  catch { exit 0 }
}
throw 'ProjectFlow is still responding on port 4173.'
