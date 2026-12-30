@echo off
setlocal
set "ROOT=%~dp0"
if not exist "%ROOT%Runtime\node.exe" (
  echo ProjectFlow bundled Node.js runtime is missing.
  pause
  exit /b 1
)
if not exist "%ROOT%App\scripts\projectflow-recover-ci-owner.mjs" (
  echo Owner recovery utility is missing. Please contact ProjectFlow support.
  pause
  exit /b 1
)
if exist "%ROOT%Stop-ProjectFlow.ps1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%Stop-ProjectFlow.ps1"
  if errorlevel 1 (
    echo ProjectFlow could not be stopped safely. Recovery cancelled.
    pause
    exit /b 1
  )
)
"%ROOT%Runtime\node.exe" "%ROOT%App\scripts\projectflow-recover-ci-owner.mjs" --app-root "%ROOT%App" --data-root "%ROOT%Data"
if errorlevel 1 (
  echo Owner recovery did not complete. Existing files were preserved or restored.
  pause
  exit /b 1
)
echo.
echo Owner recovery completed. Start ProjectFlow normally and use the new password.
pause
