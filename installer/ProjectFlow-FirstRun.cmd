@echo off
setlocal
set "PF_HOME=%LOCALAPPDATA%\ProjectFlow"
set "PF_OWNER=%PF_HOME%\Owner"
set "PF_DATA=%PF_HOME%\data"
set "PF_APP=%~dp0App"
set "PF_NODE=%~dp0Runtime\node.exe"
if not exist "%PF_NODE%" (
  echo ProjectFlow's bundled runtime is missing. Repair or reinstall ProjectFlow.
  pause
  exit /b 1
)
if not exist "%PF_OWNER%\owner-private.pem" (
  echo.
  echo Welcome to ProjectFlow. This one-time step creates your private Owner identity.
  echo Keep the Owner folder on this PC and never place its private key in a shared folder.
  "%PF_NODE%" "%PF_APP%\scripts\projectflow-owner.mjs" keygen
  if errorlevel 1 (
    echo Owner key generation failed. No existing identity was overwritten.
    pause
    exit /b 1
  )
)
if not exist "%PF_HOME%\data\security.sqlite" goto ProvisionOwner
if not exist "%PF_OWNER%\owner-profile.json" goto ProvisionOwner
goto StartRuntime

:ProvisionOwner
echo.
echo Set up your ProjectFlow Owner account. Your password is entered locally and hidden.
"%PF_NODE%" "%PF_APP%\scripts\projectflow-owner.mjs" provision --data-dir "%PF_DATA%"
if errorlevel 1 (
  echo Owner setup did not complete. Run ProjectFlow again to retry safely.
  pause
  exit /b 1
)

:StartRuntime
call "%~dp0Start-ProjectFlow.cmd"
