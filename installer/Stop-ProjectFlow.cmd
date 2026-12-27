@echo off
setlocal
powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0ProjectFlow-Stop.ps1"
if errorlevel 1 (
  echo ProjectFlow could not be stopped safely. Check its local runtime.
  pause
)
