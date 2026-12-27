$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$homePath = Join-Path $env:LOCALAPPDATA 'ProjectFlow'
$app = Join-Path $root 'App'
$node = Join-Path $root 'Runtime/node.exe'
$server = Join-Path $app 'dist-local/localServer.js'
New-Item -ItemType Directory -Force -Path $homePath | Out-Null
if (-not (Test-Path $node) -or -not (Test-Path $server)) {
  [System.Windows.Forms.MessageBox]::Show('ProjectFlow runtime files are missing. Repair or reinstall ProjectFlow.', 'ProjectFlow', 'OK', 'Error') | Out-Null
  exit 1
}
$pidFile = Join-Path $homePath 'runtime.pid'
if (Test-Path $pidFile) {
  $oldPid = 0
  if ([int]::TryParse((Get-Content $pidFile -Raw).Trim(), [ref]$oldPid)) {
    $oldProcess = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
    if ($oldProcess) {
      try {
        $details = Get-CimInstance Win32_Process -Filter "ProcessId = $oldPid" -ErrorAction Stop
        if ($details.CommandLine -like '*dist-local*localServer.js*') {
          Start-Process 'http://127.0.0.1:4173/'
          exit 0
        }
      } catch {}
    }
  }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}
$env:PROJECTFLOW_HOME = $homePath
$process = Start-Process -FilePath $node -ArgumentList ('"' + $server + '"') -WorkingDirectory $app -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $homePath 'runtime.log') -RedirectStandardError (Join-Path $homePath 'runtime-error.log')
Set-Content -Path $pidFile -Value $process.Id
for ($i = 0; $i -lt 60; $i++) {
  if ($process.HasExited) {
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    [System.Windows.Forms.MessageBox]::Show('ProjectFlow could not start. Check the local runtime log in %LOCALAPPDATA%\ProjectFlow.', 'ProjectFlow', 'OK', 'Error') | Out-Null
    exit 1
  }
  try {
    Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:4173/' -TimeoutSec 2 | Out-Null
    Start-Process 'http://127.0.0.1:4173/'
    exit 0
  } catch { Start-Sleep -Seconds 1 }
}
Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
[System.Windows.Forms.MessageBox]::Show('ProjectFlow did not become ready. Check the local runtime log in %LOCALAPPDATA%\ProjectFlow.', 'ProjectFlow', 'OK', 'Error') | Out-Null
exit 1
