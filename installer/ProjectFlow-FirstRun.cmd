@echo off
setlocal
set "PF_HOME=%LOCALAPPDATA%\ProjectFlow"
set "PF_OWNER=%PF_HOME%\Owner"
set "PF_DATA=%PF_HOME%\data"
set "PF_APP=%~dp0App"
set "PF_NODE=%~dp0Runtime\node.exe"
set "PF_SETUP=%~dp0ProjectFlow-Setup-Owner.ps1"
if not exist "%PF_NODE%" (
  echo ProjectFlow's bundled runtime is missing. Repair or reinstall ProjectFlow.
  pause
  exit /b 1
)
if not exist "%PF_OWNER%\owner-private.pem" (
  "%PF_NODE%" "%PF_APP%\scripts\projectflow-owner.mjs" keygen --key-dir "%PF_OWNER%"
  if errorlevel 1 (
    echo Owner identity creation failed. No existing identity was overwritten.
    pause
    exit /b 1
  )
)
if not exist "%PF_HOME%\data\security.sqlite" goto ProvisionOwner
if not exist "%PF_OWNER%\owner-profile.json" goto ProvisionOwner
goto StartRuntime

:ProvisionOwner
if not exist "%PF_SETUP%" (
  echo ProjectFlow Owner setup is missing. Repair or reinstall ProjectFlow.
  pause
  exit /b 1
)
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "%PF_SETUP%" -NodePath "%PF_NODE%" -OwnerScript "%PF_APP%\scripts\projectflow-owner.mjs" -KeyDir "%PF_OWNER%" -DataDir "%PF_DATA%"
if errorlevel 1 exit /b 1

:StartRuntime
call "%~dp0Start-ProjectFlow.cmd"
