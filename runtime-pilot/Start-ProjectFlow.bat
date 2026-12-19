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
start "" /b node.exe server.mjs
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:4179"
echo ProjectFlow runtime pilot is running.
echo Data is stored in %PROJECTFLOW_DATA_DIR%
echo Close this window or press Ctrl+C to stop the pilot.
pause
