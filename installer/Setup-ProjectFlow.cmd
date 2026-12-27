@echo off
setlocal
cd /d "%~dp0"
if not exist "Windows\ProjectFlow-Setup.exe" (
  echo The Windows installer is missing from this universal package.
  pause
  exit /b 1
)
start "" "Windows\ProjectFlow-Setup.exe"
