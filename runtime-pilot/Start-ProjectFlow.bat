@echo off
setlocal
cd /d "%~dp0"
if not defined LOCALAPPDATA (
  echo LOCALAPPDATA is not available. Cannot choose a safe user data folder.
  pause
  exit /b 1
)
set "PROJECTFLOW_DATA_DIR=%LOCALAPPDATA%\ProjectFlow\RuntimePilot\data"
if not exist "%PROJECTFLOW_DATA_DIR%" mkdir "%PROJECTFLOW_DATA_DIR%"
echo Starting ProjectFlow runtime pilot...
echo Data is stored in %PROJECTFLOW_DATA_DIR%
echo Keep this window open while using the pilot.
echo Press Ctrl+C to stop the local server.
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start "" http://127.0.0.1:4179"
node.exe server.mjs
echo ProjectFlow runtime pilot has stopped.
pause
