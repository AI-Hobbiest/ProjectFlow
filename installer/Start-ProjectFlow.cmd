@echo off
setlocal
powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0ProjectFlow-Start.ps1"
if errorlevel 1 exit /b 1
