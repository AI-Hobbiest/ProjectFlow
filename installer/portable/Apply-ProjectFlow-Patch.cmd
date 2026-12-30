@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Apply-ProjectFlow-Patch.ps1" -PatchFolder "%~dp0Patch"
if errorlevel 1 pause
