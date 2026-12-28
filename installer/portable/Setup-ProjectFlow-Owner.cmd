@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Setup-ProjectFlow-Owner.ps1"
if errorlevel 1 pause
