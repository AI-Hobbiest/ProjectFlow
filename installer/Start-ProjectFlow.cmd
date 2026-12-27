@echo off
setlocal
set "PF_HOME=%LOCALAPPDATA%\ProjectFlow"
set "PF_APP=%~dp0App"
set "PF_NODE=%~dp0Runtime\node.exe"
if not exist "%PF_NODE%" (
  echo ProjectFlow's bundled runtime is missing. Repair or reinstall ProjectFlow.
  pause
  exit /b 1
)
if not exist "%PF_APP%\dist\index.html" (
  echo ProjectFlow application files are missing. Repair or reinstall ProjectFlow.
  pause
  exit /b 1
)
cd /d "%PF_APP%"
set "PROJECTFLOW_HOME=%PF_HOME%"
start "" powershell.exe -NoProfile -WindowStyle Hidden -Command "$u='http://127.0.0.1:4173'; for($i=0;$i -lt 60;$i++){try{Invoke-WebRequest -UseBasicParsing $u -TimeoutSec 2 | Out-Null; Start-Process $u; exit}catch{Start-Sleep -Seconds 1}}"
"%PF_NODE%" "%PF_APP%\dist-local\localServer.js"
if errorlevel 1 (
  echo.
  echo ProjectFlow stopped because the local service reported an error.
  pause
)
